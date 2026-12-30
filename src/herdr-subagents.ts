import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { backgroundActivity, summarize, type Run, type Progress } from './child-activity.ts';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";

type Row = { agent: string; startedAt: number; status: "working" | "idle" | "blocked" | "done"; endedAt?: number };
type Entry = { key: string; agent: string; startedAt: number; role?: string; activity?: string; tokens?: { total?: number } };
type Status = {
  fleet?: { entries: Entry[] };
  asyncSnapshot?: { runs: Run[] };
};

// The public fleet includes both foreground controls and background jobs. Never
// serialize the RPC reply itself: it can contain goals, paths and transcripts.
function project(data: Status, finished: Row[]): Row[] {
  const rows: Row[] = (data.fleet?.entries ?? []).map(({ agent, startedAt }) => ({ agent, startedAt, status: "working" }));
  for (const run of data.asyncSnapshot?.runs ?? []) {
    for (const step of run.children ?? []) {
      const { agent, state, endedAt } = step;
      const startedAt = step.startedAt ?? run.startedAt;
      if (!agent || !startedAt) continue;
      if (state === "queued") {
        const row = rows.find(r => r.agent === agent && r.startedAt === startedAt && r.status === "working");
        if (row) row.status = "idle";
      } else if (endedAt && Date.now() - endedAt < 10000) {
        const current = rows.find(row => !row.endedAt && row.agent === agent && row.startedAt === startedAt);
        const status = state === "complete" ? "done" : "blocked";
        if (current) Object.assign(current, { endedAt, status });
        else rows.push({ agent, startedAt, endedAt, status });
      }
    }
  }
  // The same terminal step can arrive through fleet, async RPC and the
  // foreground result. Prefer terminal state without merging separate starts.
  const terminal = rows.filter(row => row.endedAt);
  for (const row of finished) {
    const match = terminal.findIndex(other => other.agent === row.agent && other.startedAt === row.startedAt);
    if (match < 0) rows.push(row);
    else terminal.splice(match, 1);
  }
  return rows;
}

export default function herdrSubagents(pi: ExtensionAPI) {
  const id = process.env.HC_TERMINAL_ID;
  if (!id || !/^t[a-zA-Z0-9]+$/.test(id)) return;
  const dir = join(homedir(), ".cache", "pi-herdr");
  const path = join(dir, `${id}.json`);
  const tabs = process.env.PI_HERDR_TABS !== '0' && existsSync(join(homedir(), '.config/pi-herdr/tabs'));
  const native = tabs && existsSync(join(homedir(), '.config/pi-herdr/native-tabs'));
  const viewer = native ? { pid: process.pid, session: randomUUID(), cwd: process.cwd() } : undefined;
  const helper = fileURLToPath(new URL('../bin/herdr-service', import.meta.url));
  let visible: boolean | undefined;
  let placement = Promise.resolve();
  // Serialize transitions, including shutdown during an in-flight open. No polling of the layout.
  function show(open: boolean, added = false) {
    if (!tabs || (native && !open) || (open === visible && !(native && added))) return;
    visible = open;
    placement = placement.then(() => new Promise<void>(resolve => {
      if (visible !== open) return resolve();
      execFile(helper, ['_tabs', native ? 'native' : open ? 'open' : 'close'], { timeout: 4000 }, error => {
        if (error && visible === open) visible = undefined;
        resolve();
      });
    }));
  }
  let active = false;
  let published = false;
  let finished: Row[] = [];
  let timer: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let cancel: (() => void) | undefined;
  let dirty = false;
  // Foreground fleet entries omit the launch label. Only associate an unambiguous
  // new child; prompts, tool arguments and transcripts stay out of the snapshot.
  const launches = new Map<string, { agent: string; label: string }[]>();
  let labels = new Map<string, string | undefined>();
  pi.on('tool_execution_start', event => {
    if (!active || !tabs || event.toolName !== 'subagent') return;
    const input = event.args;
    const tasks = Array.isArray(input?.tasks) ? input.tasks : [input];
    launches.set(event.toolCallId, tasks.filter(t => typeof t?.agent === 'string')
      .map(t => ({ agent: t.agent, label: typeof t.label === 'string' ? t.label.slice(0, 80) : '' })));
    refresh();
  });

  const foreground = new Map<string, { agent?: string; stats: ReturnType<typeof summarize> }[]>();
  function publish(rows: Row[], entries: Entry[] = [], runs: Run[] = []) {
    const panels = tabs ? entries.filter(e => typeof e.key === 'string').map(e => {
      let label = e.role || labels.get(e.key);
      if (!label && !labels.has(e.key)) {
        const matches = [...launches.values()].flat().filter(t => t.agent === e.agent);
        const fresh = entries.filter(t => t.agent === e.agent && !labels.has(t.key));
        if (matches.length === 1 && fresh.length === 1) label = matches[0].label || undefined;
      }
      const updates = [...foreground.values()].flat().filter(p => p.agent === e.agent);
      const stats = backgroundActivity(e, runs, entries, native) ??
        (updates.length === 1 && entries.filter(p => p.agent === e.agent).length === 1 ? updates[0].stats : undefined);
      return { key: e.key, agent: e.agent, startedAt: e.startedAt, label, stats,
        activity: e.activity, tokens: e.tokens?.total };
    }) : undefined;
    const added = panels?.some(p => !labels.has(p.key));
    labels = new Map(panels?.map(p => [p.key, p.label]));
    if (!panels?.length) show(false);
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      if (!rows.length && !(native && active && published)) {
        if (published) rmSync(path, { force: true });
        published = false;
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify({ at: Date.now(), rows, panels, viewer }), { mode: 0o600 });
      renameSync(tmp, path);
      published = true;
      if (panels?.length) show(true, added);
    } catch {
      // An unavailable cache must not interfere with Pi.
      try { rmSync(tmp, { force: true }); } catch {}
    }
  }

  function refresh() {
    if (!active) return;
    if (cancel) { dirty = true; return; }
    clearTimeout(heartbeat);
    if (!timer) timer = setTimeout(request, 200);
  }

  function request() {
    timer = undefined;
    const requestId = randomUUID();
    const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, payload => {
      const reply = payload as { success: boolean; data: Status };
      complete(reply.success ? reply.data : undefined);
    });
    const timeout = setTimeout(() => complete(), 3000);
    cancel = () => { off(); clearTimeout(timeout); cancel = undefined; };
    function complete(data?: Status) {
      cancel?.();
      finished = finished.filter(row => Date.now() - row.endedAt! < 10000);
      let idle = false;
      if (data?.fleet) {
        const rows = project(data, finished);
        publish(rows, data.fleet.entries, data.asyncSnapshot?.runs);
        idle = !rows.length;
      }
      if (dirty) refresh();
      // Heartbeat only while displaying rows. A crashed Pi expires in Herdr.
      else if (published && !idle) heartbeat = setTimeout(request, visible ? 1000 : 3000);
      dirty = false;
    }
    pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status", params: {} });
  }

  pi.on("session_start", (_, ctx) => {
    active = ctx.mode === "tui";
    refresh();
  });
  pi.events.on("subagents:rpc:v1:ready", refresh);
  for (const event of ["jobs-changed", "async-started", "async-complete", "child-status", "process-terminal"]) {
    pi.events.on(`subagent:${event}`, refresh);
  }
  pi.on("tool_execution_update", event => {
    if (!active || !['subagent', 'subagent_workflow'].includes(event.toolName)) return;
    const progress = event.partialResult?.details?.progress;
    if (tabs && Array.isArray(progress)) foreground.set(event.toolCallId, progress.filter(Boolean)
      .map((p: Progress) => ({ agent: p.agent, stats: summarize(p, native) })));
    refresh();
  });
  pi.on("tool_execution_end", event => {
    foreground.delete(event.toolCallId);
    if (event.toolName === "subagent_workflow") refresh();
    if (!active || event.toolName !== "subagent") return;
    launches.delete(event.toolCallId);
    const endedAt = Date.now();
    for (const result of event.result?.details?.results ?? []) {
      if (typeof result.agent !== "string" || typeof result.exitCode !== "number") continue;
      finished.push({ agent: result.agent, startedAt: endedAt - (result.durationMs ?? event.durationMs ?? 0),
        endedAt, status: result.exitCode === 0 ? "done" : "blocked" });
    }
    refresh();
  });
  pi.on("session_shutdown", () => {
    active = dirty = false;
    clearTimeout(timer);
    clearTimeout(heartbeat);
    timer = undefined;
    cancel?.();
    finished = [];
    foreground.clear();
    launches.clear();
    if (published || visible !== undefined) publish([]);
    return placement;
  });
}
