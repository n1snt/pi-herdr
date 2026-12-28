import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

// Session totals include prior branches, as Pi's /session does. Use persisted
// records so reloads don't lose counts. Never return raw events or identifiers.
export function sessionStats(ctx: ExtensionContext) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const stats = { calls: 0, tools: 0, nested: 0, errors: 0, compactions: 0, drops: 0 };
  const dropped = new Set<string>();
  for (const entry of ctx.sessionManager.getEntries()) {
    const item = entry.type === "message" ? entry.message : entry;
    if ("usage" in item && item.usage) {
      tokens.input += item.usage.input;
      tokens.output += item.usage.output;
      tokens.cacheRead += item.usage.cacheRead ?? 0;
      tokens.cacheWrite += item.usage.cacheWrite ?? 0;
    }
    if (entry.type === "compaction") stats.compactions++;
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "assistant") {
      stats.calls++;
      for (const d of message.diagnostics ?? []) {
        if (d.type !== "openai_input_transformations") continue;
        const changes = (d.details as { transformations?: unknown })?.transformations;
        if (!Array.isArray(changes)) continue;
        for (const change of changes) {
          if (change?.type === "reasoning" && change.action === "removed" && typeof change.id === "string") {
            dropped.add(change.id); // The provider repeats removals on later requests.
          }
        }
      }
    } else if (message.role === "toolResult") {
      stats.tools++;
      if (message.isError) stats.errors++;
      for (const call of message.nestedCalls?.calls ?? []) {
        stats.nested++;
        if (call.status === "error") stats.errors++;
      }
    }
  }
  stats.drops = dropped.size;
  return { tokens, stats };
}
