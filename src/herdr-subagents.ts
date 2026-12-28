import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Row = { agent: string; startedAt: number; status: "working" | "idle" | "blocked" | "done"; endedAt?: number };
type Step = { agent?: string; startedAt?: number; endedAt?: number; state: string };
type Status = {
  fleet?: { entries: { agent: string; startedAt: number }[] };
  asyncSnapshot?: { runs: { startedAt?: number; children?: Step[] }[] };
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
  let active = false;
  let published = false;
  let finished: Row[] = [];
  let timer: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let cancel: (() => void) | undefined;
  let dirty = false;

  function publish(rows: Row[]) {
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      if (!rows.length) {
        if (published) rmSync(path, { force: true });
        published = false;
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify({ at: Date.now(), rows }), { mode: 0o600 });
      renameSync(tmp, path);
      published = true;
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
      if (data?.fleet) publish(project(data, finished));
      if (dirty) refresh();
      // Heartbeat only while displaying rows. A crashed Pi expires in Herdr.
      else if (published) heartbeat = setTimeout(request, 3000);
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
    if (event.toolName === "subagent") refresh();
  });
  pi.on("tool_execution_end", event => {
    if (!active || event.toolName !== "subagent") return;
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
    publish([]);
  });
}
