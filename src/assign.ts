// The assignment solver (docs/SPEC-SPLIT-TASKS-2026-11.md §5).
//
// Exact, not greedy. Each member takes nothing, one part, or (when allowed) two parts whose
// combined value stays under the value share. We search every such choice with dynamic
// programming over the set of parts already taken (at most 2^16 states), so the result is the
// true optimum of this objective, in order of priority:
//   1. assign as many parts as possible;
//   2. then the lowest total cost: rank cost (1st 0, 2nd 100, 3rd 200), minus up to 50 for track
//      record in the part's class, plus 150 for each member's second part (spreads the work);
//   3. then the lowest sum of seeded priorities, a hash of (seed, member, part).
// Members are processed in id order, so input order never changes the answer. Anyone with the
// plan, members, preferences and seed can rerun this and get the same assignment.
//
// Members are only assigned parts they ranked: nobody gets work they didn't ask for.

import { hash53 } from "./canonical.ts";
import { partValue } from "./validate.ts";
import type { AssignOptions, AssignResult, Assignment, Member, Preference, SplitPlan } from "./types.ts";

export const RANK_COST = [0, 0, 100, 200] as const; // index by rank
export const FIT_BONUS = 50;
export const SECOND_PART_COST = 150;
export const MAX_SOLVER_PARTS = 16;

const SCALE_COUNT = 1e14;
const SCALE_COST = 1e8;
const PRIORITY_BITS = 2 ** 20;

type Bundle = { mask: number; value: number; picks: Assignment[] };

export function priority(seed: string, member: string, part: string): number {
  return hash53(`${seed}|${member}|${part}`) % PRIORITY_BITS;
}

export function assign(plan: SplitPlan, members: Member[], prefs: Preference[], options: AssignOptions): AssignResult {
  const { seed } = options;
  if (typeof seed !== "string" || !seed) throw new Error("A seed is required: publish seedFor(plan, closesAt) when the window opens.");
  const parts = plan.parts;
  if (parts.length > MAX_SOLVER_PARTS) throw new Error(`The solver handles at most ${MAX_SOLVER_PARTS} parts; this plan has ${parts.length}.`);
  const maxParts = Math.max(1, Math.min(2, Math.floor(options.maxPartsPerMember ?? 2)));
  const share = options.maxValueShare ?? 0.3;

  const bit = new Map(parts.map((p, i) => [p.id, i]));
  const memberById = new Map<string, Member>();
  for (const m of members) {
    if (!m || typeof m.id !== "string" || !m.id) throw new Error("Every member needs an id.");
    if (memberById.has(m.id)) throw new Error(`Member "${m.id}" is listed twice.`);
    memberById.set(m.id, m);
  }

  // Validate and group preferences.
  const ranked = new Map<string, Map<string, number>>();
  for (const pref of prefs) {
    if (!memberById.has(pref.member)) throw new Error(`Preference from unknown member "${pref.member}".`);
    if (!bit.has(pref.part)) throw new Error(`Preference for unknown part "${pref.part}".`);
    if (![1, 2, 3].includes(pref.rank)) throw new Error(`Rank must be 1, 2 or 3 (member "${pref.member}").`);
    const mine = ranked.get(pref.member) ?? new Map<string, number>();
    if (mine.has(pref.part)) throw new Error(`Member "${pref.member}" ranked part "${pref.part}" twice.`);
    if ([...mine.values()].includes(pref.rank)) throw new Error(`Member "${pref.member}" gave rank ${pref.rank} twice.`);
    mine.set(pref.part, pref.rank);
    ranked.set(pref.member, mine);
  }

  const total = parts.reduce((s, p) => s + partValue(p), 0);
  const byId = new Map(parts.map((p) => [p.id, p]));

  // Each member's options: single parts, then pairs.
  const ids = [...ranked.keys()].filter((id) => id !== options.poster).sort();
  const bundlesFor = ids.map((id) => {
    const m = memberById.get(id)!;
    const singles: (Bundle & { part: string; cost: number; prio: number })[] = [];
    for (const [partId, rank] of [...ranked.get(id)!.entries()].sort((a, b) => a[1] - b[1])) {
      const p = byId.get(partId)!;
      const cap = m.maxQuote;
      if (cap !== null && cap !== undefined && typeof p.quote === "number" && p.quote > cap) continue; // over their cap
      const fit = Math.max(0, Math.min(1, m.fit?.[p.class] ?? 0));
      const cost = RANK_COST[rank] - Math.round(fit * FIT_BONUS);
      const prio = priority(seed, id, partId);
      singles.push({ part: partId, cost, prio, mask: 1 << bit.get(partId)!, value: -SCALE_COUNT + cost * SCALE_COST + prio, picks: [{ part: partId, member: id, rank }] });
    }
    const bundles: Bundle[] = [...singles];
    if (maxParts >= 2) {
      for (let a = 0; a < singles.length; a++) {
        for (let b = a + 1; b < singles.length; b++) {
          const x = singles[a];
          const y = singles[b];
          if (partValue(byId.get(x.part)!) + partValue(byId.get(y.part)!) > share * total + 1e-9) continue;
          bundles.push({
            mask: x.mask | y.mask,
            value: -2 * SCALE_COUNT + (x.cost + y.cost + SECOND_PART_COST) * SCALE_COST + x.prio + y.prio,
            picks: [...x.picks, ...y.picks],
          });
        }
      }
    }
    return bundles;
  });

  // Dynamic programming over the set of taken parts.
  const size = 1 << parts.length;
  let dp = new Float64Array(size).fill(Infinity);
  dp[0] = 0;
  const choices: Int16Array[] = [];
  for (const bundles of bundlesFor) {
    const next = Float64Array.from(dp);
    const choice = new Int16Array(size).fill(-1);
    for (let mask = 0; mask < size; mask++) {
      const base = dp[mask];
      if (base === Infinity) continue;
      for (let k = 0; k < bundles.length; k++) {
        const b = bundles[k];
        if (mask & b.mask) continue;
        const nm = mask | b.mask;
        const v = base + b.value;
        if (v < next[nm]) { next[nm] = v; choice[nm] = k; }
      }
    }
    dp = next;
    choices.push(choice);
  }

  let best = 0;
  for (let mask = 1; mask < size; mask++) if (dp[mask] < dp[best]) best = mask;
  const picks: Assignment[] = [];
  let mask = best;
  for (let i = choices.length - 1; i >= 0; i--) {
    const k = choices[i][mask];
    if (k < 0) continue;
    const b = bundlesFor[i][k];
    picks.push(...b.picks);
    mask ^= b.mask;
  }

  const byPart = new Map(picks.map((a) => [a.part, a]));
  return {
    seed,
    assignments: parts.flatMap((p) => (byPart.has(p.id) ? [byPart.get(p.id)!] : [])),
    leftovers: parts.filter((p) => !byPart.has(p.id)).map((p) => p.id),
    people: new Set(picks.map((a) => a.member)).size,
  };
}
