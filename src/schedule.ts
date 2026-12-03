import type { Part, Schedule, SplitPlan } from "./types.ts";

export const HOURS_BY_SIZE = { S: 4, M: 8, L: 24 } as const;

export function partHours(p: Part): number {
  return typeof p.hours === "number" && p.hours > 0 ? p.hours : HOURS_BY_SIZE[p.size] ?? 8;
}

/** Part ids in a topological order, or null when `after` links form a loop. Ties keep plan order. */
export function topoOrder(parts: Part[]): string[] | null {
  const index = new Map(parts.map((p, i) => [p.id, i]));
  const indegree = parts.map((p) => p.after.filter((a) => index.has(a)).length);
  const children = parts.map(() => [] as number[]);
  parts.forEach((p, i) => p.after.forEach((a) => {
    const j = index.get(a);
    if (j !== undefined) children[j].push(i);
  }));
  const ready = indegree.flatMap((d, i) => (d === 0 ? [i] : []));
  const out: string[] = [];
  while (ready.length) {
    ready.sort((x, y) => x - y);
    const i = ready.shift()!;
    out.push(parts[i].id);
    for (const c of children[i]) if (--indegree[c] === 0) ready.push(c);
  }
  return out.length === parts.length ? out : null;
}

/** Waves, critical path and expected finish time. Null when the plan has a loop. */
export function schedule(plan: SplitPlan, joinsHours = 4, integrationHours = 8): Schedule | null {
  const order = topoOrder(plan.parts);
  if (!order) return null;
  const byId = new Map(plan.parts.map((p) => [p.id, p]));
  const wave = new Map<string, number>();
  const finish = new Map<string, number>(); // hours from the end of wave 0
  const via = new Map<string, string | null>();
  for (const id of order) {
    const p = byId.get(id)!;
    let w = 1;
    let start = 0;
    let from: string | null = null;
    for (const a of p.after) {
      if (!byId.has(a)) continue;
      w = Math.max(w, wave.get(a)! + 1);
      if (finish.get(a)! > start) { start = finish.get(a)!; from = a; }
    }
    wave.set(id, w);
    finish.set(id, start + partHours(p));
    via.set(id, from);
  }
  const waves: string[][] = [[]];
  if (plan.joins.length) waves[0] = plan.joins.map((j) => j.id);
  for (const p of plan.parts) {
    const w = wave.get(p.id)!;
    while (waves.length <= w) waves.push([]);
    waves[w].push(p.id);
  }
  let end: string | null = null;
  for (const p of plan.parts) if (end === null || finish.get(p.id)! > finish.get(end)!) end = p.id;
  const criticalPath: string[] = [];
  for (let cur = end; cur; cur = via.get(cur) ?? null) criticalPath.unshift(cur);
  const criticalHours = end ? finish.get(end)! : 0;
  return {
    waves,
    criticalPath,
    criticalHours,
    finishHours: (plan.joins.length ? joinsHours : 0) + criticalHours + integrationHours,
  };
}
