import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sessionStats } from "./observability.ts";

type Limit = { minutes: number; left: number; reset: number };

function servers(dir: string): Record<string, { enabled?: boolean }> {
  try { return JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")).mcpServers ?? {}; }
  catch { return {}; }
}

export default function herdrStatus(pi: ExtensionAPI) {
  const id = process.env.HC_TERMINAL_ID;
  if (!id || !/^t[a-zA-Z0-9]+$/.test(id)) return;
  const dir = join(homedir(), ".cache", "pi-herdr");
  const file = join(dir, `status-${id}.json`);
  let timer: NodeJS.Timeout | undefined;
  let quota: { at: number; plan: string; limits: Limit[] } | undefined;

  const pending = new Set<string>();
  let current: ExtensionContext | undefined;
  function prompt(data: unknown, open: boolean) {
    const id = (data as { requestId?: unknown })?.requestId;
    if (!current || typeof id !== "string" || !id) return;
    if (open) pending.add(id);
    else if (!pending.delete(id)) return;
    publish(current);
  }
  // Observe only. Never persist commands, choices, request IDs or reasons.
  pi.events.on("permissions:ui_prompt", event => prompt(event, true));
  pi.events.on("permissions:decision", event => prompt(event, false));

  function publish(ctx: ExtensionContext) {
    try {
      const config = {
        ...servers(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")),
        ...(ctx.isProjectTrusted() ? servers(join(ctx.cwd, ".pi")) : {}),
      };
      const tools = pi.getAllTools().map(t => t.name);
      const mcp = Object.entries(config).map(([name, entry]) => {
        const prefix = `mcp__${name.replaceAll("-", "_")}__`;
        const state = tools.some(tool => tool.startsWith(prefix)) ? "Connected" :
          entry.enabled === false || process.argv.includes("--no-mcp") ? "Disabled" : "Not ready";
        return { name, state };
      });
      const { tokens, stats } = sessionStats(ctx);
      const sample: { activeMs?: number; verification?: string; profile?: string; taskState?: string;
        gaps?: number; decision?: string; reserved?: boolean; mission?: { phase: string; repairs: number } } = {};
      pi.events.emit("pi-harness:sample", sample);
      const harness = {
        ...stats, activeMs: sample.activeMs, verification: sample.verification,
        profile: sample.profile, taskState: sample.taskState, gaps: sample.gaps,
        decision: sample.decision, reserved: sample.reserved,
        phase: sample.mission?.phase, repairs: sample.mission?.repairs,
      };
      // Never persist MCP settings, provider headers, or raw stream events.
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ at: Date.now(), mcp, quota, tokens, harness, pending: pending.size }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch { /* Reporting must not interrupt the session. */ }
  }

  function update(ctx: ExtensionContext, plan: unknown, windows: unknown[]) {
    if (!timer) return;
    const limits: Limit[] = [];
    for (const item of windows) {
      const w = item as Record<string, unknown> | undefined;
      if (w?.used_percent == null || w.used_percent === "") continue;
      const used = Number(w.used_percent), reset = Number(w.reset_at) * 1000;
      const minutes = Number(w.window_minutes ?? Number(w.limit_window_seconds) / 60);
      if (used >= 0 && used <= 100 && Number.isFinite(minutes) && minutes > 0 &&
          Number.isFinite(reset) && reset > Date.now()) {
        limits.push({ minutes, left: 100 - used, reset });
      }
    }
    if (!limits.length) return;
    quota = { at: Date.now(), plan: typeof plan === "string" && /^[\w-]{1,24}$/.test(plan) ? plan : "", limits };
    publish(ctx);
  }

  pi.on("session_start", (_, ctx) => {
    if (ctx.mode !== "tui") return;
    clearInterval(timer);
    quota = undefined;
    current = ctx;
    pending.clear();
    timer = setInterval(() => publish(ctx), 5000);
    timer.unref();
    publish(ctx);
  });
  pi.on("model_select", (_, ctx) => {
    quota = undefined;
    if (timer) publish(ctx);
  });
  pi.on("after_provider_response", ({ headers }, ctx) => {
    if (ctx.model?.provider !== "openai-codex") return;
    update(ctx, headers["x-codex-plan-type"], ["primary", "secondary"].map(key => ({
      used_percent: headers[`x-codex-${key}-used-percent`],
      window_minutes: headers[`x-codex-${key}-window-minutes`],
      reset_at: headers[`x-codex-${key}-reset-at`],
    })));
  });
  pi.on("provider_stream_event", ({ provider, data }, ctx) => {
    if (provider !== "openai-codex" || ctx.model?.provider !== provider) return;
    const event = data as { type?: string; plan_type?: string; rate_limits?: { primary?: unknown; secondary?: unknown } };
    if (event?.type === "codex.rate_limits" && event.rate_limits) {
      update(ctx, event.plan_type, [event.rate_limits.primary, event.rate_limits.secondary]);
    }
  });
  pi.on("session_shutdown", () => {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    current = undefined;
    pending.clear();
    try { rmSync(file, { force: true }); } catch { /* Snapshots also expire. */ }
  });
}
