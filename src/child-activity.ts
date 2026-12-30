import { lstatSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Progress = {
  agent?: string; toolCount?: number; turnCount?: number; currentTool?: string; sessionFile?: string;
  recentTools?: { tool?: string; endMs?: number }[];
};
export type Step = {
  id?: string; agent?: string; label?: string; startedAt?: number; endedAt?: number;
  state: string; activity?: Progress;
};
export type Run = { id?: string; startedAt?: number; children?: Step[] };
type Child = { agent: string; startedAt: number; role?: string };

const toolName = (value: unknown) => typeof value === 'string' && /^[\w.:-]{1,96}$/.test(value) ? value : undefined;
const count = (n?: number) => Number.isSafeInteger(n) && n! >= 0 ? n : undefined;

// Never pass through the raw progress object: it includes arguments, output and prompts.
export function summarize(progress: Progress, native = false) {
  const tools = Array.isArray(progress.recentTools) ? progress.recentTools.slice(-60).flatMap(t => {
    const name = toolName(t?.tool);
    return name ? [{ name, at: count(t.endMs) }] : [];
  }) : [];
  const session = native && typeof progress.sessionFile === 'string' && progress.sessionFile.endsWith('/session.jsonl')
    ? progress.sessionFile : undefined;
  return { tools, session, toolCount: count(progress.toolCount) ?? tools.length,
    turns: count(progress.turnCount), current: toolName(progress.currentTool) };
}

// The RPC exposes counts but only names the tool running at the exact poll instant.
// Use the bounded recent-tools list for the specific active run, never its transcript.
function recent(run: Run, step: Step, native: boolean) {
  if (!run.id || !/^[a-f0-9-]{36}$/i.test(run.id) || !/^step:\d+$/.test(step.id ?? '')) return;
  const root = process.env.PI_SUBAGENTS_TEMP_ROOT?.trim() || join(tmpdir(), `pi-subagents-uid-${process.getuid?.()}`);
  const file = join(root, 'async-subagent-runs', run.id, 'status.json');
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 2_000_000 || stat.uid !== process.getuid?.()) return;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const item = data.steps?.[Number(step.id!.slice(5))];
    if (data.runId === run.id && item?.agent === step.agent) return summarize(item, native);
  } catch { /* The status file can be absent during startup or cleanup. */ }
}

export function backgroundActivity(entry: Child, runs: Run[], peers: Child[], native = false) {
  const same = (agent?: string, startedAt?: number, label?: string) => agent === entry.agent &&
    startedAt === entry.startedAt && (!entry.role || entry.role === label);
  if (peers.filter(p => same(p.agent, p.startedAt, p.role)).length !== 1) return;
  const matches = runs.flatMap(run => (run.children ?? []).filter(step => !step.endedAt &&
    same(step.agent, step.startedAt ?? run.startedAt, step.label)).map(step => ({ run, step })));
  if (matches.length !== 1) return;
  const { run, step } = matches[0];
  return recent(run, step, native) ?? summarize(step.activity ?? {});
}
