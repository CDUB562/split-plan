// The rule book: deterministic checks over a Split Plan (docs/SPEC-SPLIT-TASKS-2026-11.md §4).

import { globsOverlap, isSupportedGlob } from "./globs.ts";
import { partHours, schedule, topoOrder } from "./schedule.ts";
import type { CheckOptions, Finding, Part, Report, RuleId, SplitPlan } from "./types.ts";

export const MIN_PARTS = 3;
export const MAX_PARTS = 12;
export const MIN_BRIEF = 80;
export const MIN_CHECK = 12;
export const BALANCE_WARN = 2.5;
export const BALANCE_FAIL = 4;
export const WIDTH_SHARE = 0.6;

const SIZES = new Set(["S", "M", "L"]);
const JOIN_KINDS = new Set(["function", "api", "schema", "event", "file"]);
/** Join kinds the Lead can deliver completely in wave 0, so no part has to implement them. */
const WAVE0_COMPLETE = new Set(["schema", "file"]);
const VAGUE = /\b(works? (well|fine|properly|correctly|as expected)|looks? (good|nice|right)|is (good|nice|better|clean|done|fine)|high[- ]quality|as (needed|appropriate)|etc\.?$|and so on|best practices)\b/i;
const LEANS_ON_OTHERS = /\b(see|same as|like in|as in|continue from|finish) (the )?(part|step|task|above|below|previous|other)\b/i;

/** The value one part carries: its quote when known, else its promised hours. */
export function partValue(p: Part): number {
  return typeof p.quote === "number" && p.quote > 0 ? p.quote : partHours(p);
}

function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}
function isIntArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.every((x) => Number.isInteger(x));
}

/** Structural problems that stop every other rule. Empty when the plan is well-formed. */
export function shapeProblems(input: unknown): string[] {
  const out: string[] = [];
  const plan = input as Partial<SplitPlan> | null;
  if (!plan || typeof plan !== "object") return ["The plan is not a JSON object."];
  if (plan.version !== 1) out.push("version must be 1.");
  const parent = plan.parent;
  if (!parent || typeof parent.title !== "string" || typeof parent.brief !== "string") out.push("parent needs a title and a brief.");
  else if (!isStrArray(parent.checks) || parent.checks.length === 0) out.push("parent.checks must be a non-empty list of strings.");
  if (!Array.isArray(plan.joins)) out.push("joins must be a list (it may be empty).");
  else {
    const seen = new Set<string>();
    plan.joins.forEach((j, i) => {
      if (!j || typeof j.id !== "string" || !j.id) out.push(`joins[${i}] needs an id.`);
      else if (seen.has(j.id)) out.push(`Join id "${j.id}" is used twice.`);
      else seen.add(j.id);
      if (j && !JOIN_KINDS.has(j.kind)) out.push(`joins[${i}].kind must be one of ${[...JOIN_KINDS].join(", ")}.`);
      if (j && (typeof j.spec !== "string" || !j.spec.trim())) out.push(`joins[${i}] needs a spec.`);
    });
  }
  if (!Array.isArray(plan.parts)) out.push("parts must be a list.");
  else {
    const seen = new Set<string>();
    plan.parts.forEach((p, i) => {
      const at = `parts[${i}]`;
      if (!p || typeof p !== "object") { out.push(`${at} is not an object.`); return; }
      if (typeof p.id !== "string" || !p.id) out.push(`${at} needs an id.`);
      else if (seen.has(p.id)) out.push(`Part id "${p.id}" is used twice.`);
      else seen.add(p.id);
      if (typeof p.title !== "string" || typeof p.brief !== "string") out.push(`${at} needs a title and a brief.`);
      for (const k of ["checks", "owns", "uses", "provides", "after"] as const) {
        if (!isStrArray(p[k])) out.push(`${at}.${k} must be a list of strings.`);
      }
      if (!isIntArray(p.covers)) out.push(`${at}.covers must be a list of whole numbers.`);
      if (typeof p.class !== "string" || !p.class) out.push(`${at} needs a class.`);
      if (!SIZES.has(p.size)) out.push(`${at}.size must be S, M or L.`);
      if (p.quote !== undefined && (typeof p.quote !== "number" || !(p.quote >= 0))) out.push(`${at}.quote must be a number of 0 or more.`);
      if (p.hours !== undefined && (typeof p.hours !== "number" || !(p.hours > 0))) out.push(`${at}.hours must be a positive number.`);
    });
  }
  if (!plan.integration || !isIntArray(plan.integration.checks)) out.push("integration.checks must be a list of whole numbers (it may be empty).");
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Run every rule. Never throws on bad input: a malformed plan comes back as a "shape" failure. */
export function checkPlan(input: unknown, options: CheckOptions = {}): Report {
  const shape = shapeProblems(input);
  if (shape.length) {
    return { ok: false, score: 0, schedule: null, findings: shape.map((message) => ({ rule: "shape", level: "fail", message })) };
  }
  const plan = input as SplitPlan;
  const parts = plan.parts;
  const findings: Finding[] = [];
  const add = (rule: RuleId, level: "warn" | "fail", message: string, ids?: string[]) => findings.push({ rule, level, message, ids });
  const partIds = new Set(parts.map((p) => p.id));
  const target = Math.max(1, Math.round(options.target ?? Math.min(parts.length, 10)));

  // Head-count
  if (parts.length < MIN_PARTS) add("head-count", "fail", `A split needs at least ${MIN_PARTS} parts; this has ${parts.length}. Post it as one task instead.`);
  if (parts.length > MAX_PARTS) add("head-count", "fail", `A split has at most ${MAX_PARTS} parts; this has ${parts.length}. Merge the smallest parts.`);

  // No loops
  for (const p of parts) {
    const unknown = p.after.filter((a) => !partIds.has(a));
    if (unknown.length) add("no-loops", "fail", `Part "${p.id}" waits for parts that don't exist: ${unknown.join(", ")}.`, [p.id]);
  }
  const order = topoOrder(parts);
  if (!order) {
    const stuck = parts.filter((p) => p.after.length).map((p) => p.id);
    add("no-loops", "fail", "The 'after' links form a loop, so some parts could never start.", stuck);
  }

  // Full coverage
  const n = plan.parent.checks.length;
  const covered = new Set<number>();
  for (const p of parts) {
    const bad = p.covers.filter((c) => c < 0 || c >= n);
    if (bad.length) add("full-coverage", "fail", `Part "${p.id}" covers checks that don't exist: ${bad.join(", ")} (the parent has ${n}).`, [p.id]);
    p.covers.forEach((c) => c >= 0 && c < n && covered.add(c));
  }
  const badInt = plan.integration.checks.filter((c) => c < 0 || c >= n);
  if (badInt.length) add("full-coverage", "fail", `Integration names checks that don't exist: ${badInt.join(", ")}.`);
  plan.integration.checks.forEach((c) => c >= 0 && c < n && covered.add(c));
  const missed = plan.parent.checks.map((_, i) => i).filter((i) => !covered.has(i));
  for (const i of missed) add("full-coverage", "fail", `Nothing covers parent check ${i}: "${plan.parent.checks[i]}".`);

  // No shared files
  const overlapping = new Set<string>();
  for (const p of parts) {
    const bad = p.owns.filter((g) => !isSupportedGlob(g));
    if (bad.length) {
      overlapping.add(p.id); // unproven, so it can't earn the no-overlap points
      add("no-shared-files", "fail", `Part "${p.id}" has globs we can't check (empty, or uses [ ]): ${bad.join(", ")}. Write a bracketed folder such as [id] as *.`, [p.id]);
    }
    if (!p.owns.length) add("no-shared-files", "warn", `Part "${p.id}" owns no files. Fine for research, but nothing stops it editing other parts' files.`, [p.id]);
  }
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i];
      const b = parts[j];
      const clash = a.owns.flatMap((x) => b.owns.filter((y) => isSupportedGlob(x) && isSupportedGlob(y) && globsOverlap(x, y)).map((y) => `${x} / ${y}`));
      if (clash.length) {
        overlapping.add(a.id); overlapping.add(b.id);
        add("no-shared-files", "fail", `Parts "${a.id}" and "${b.id}" could both change the same files (${clash[0]}). Give the file to one part and expose a join.`, [a.id, b.id]);
      }
    }
  }

  // Joins closed
  const joinIds = new Set(plan.joins.map((j) => j.id));
  const providers = new Map<string, string[]>();
  const users = new Map<string, string[]>();
  for (const p of parts) {
    const unknown = [...p.uses, ...p.provides].filter((j) => !joinIds.has(j));
    if (unknown.length) add("joins-closed", "fail", `Part "${p.id}" names joins that aren't defined: ${[...new Set(unknown)].join(", ")}.`, [p.id]);
    p.provides.forEach((j) => providers.set(j, [...(providers.get(j) ?? []), p.id]));
    p.uses.forEach((j) => users.set(j, [...(users.get(j) ?? []), p.id]));
  }
  for (const j of plan.joins) {
    const by = providers.get(j.id) ?? [];
    const use = users.get(j.id) ?? [];
    if (by.length > 1) add("joins-closed", "fail", `Join "${j.id}" is implemented by more than one part: ${by.join(", ")}.`, [j.id, ...by]);
    // A schema or file join can be delivered whole in wave 0; behaviour needs a part behind the stub.
    if (by.length === 0 && use.length && !WAVE0_COMPLETE.has(j.kind)) add("joins-closed", "fail", `Join "${j.id}" is used by ${use.join(", ")} but no part implements it beyond the wave-0 stub.`, [j.id, ...use]);
    if (by.length === 0 && use.length === 0) add("joins-closed", "warn", `Join "${j.id}" is never used or implemented. Drop it.`, [j.id]);
  }

  // Stand-alone briefs and checkable parts
  const weakParts = new Set<string>();
  for (const p of parts) {
    if (p.brief.trim().length < MIN_BRIEF) {
      weakParts.add(p.id);
      add("stand-alone-briefs", "fail", `Part "${p.id}" has a ${p.brief.trim().length}-character brief; a stranger needs at least ${MIN_BRIEF}.`, [p.id]);
    } else if (LEANS_ON_OTHERS.test(p.brief)) {
      weakParts.add(p.id);
      add("stand-alone-briefs", "fail", `Part "${p.id}" points at other parts in its brief. Name a join instead so it stands alone.`, [p.id]);
    }
    if (!p.checks.length) {
      weakParts.add(p.id);
      add("checkable-parts", "fail", `Part "${p.id}" has no acceptance checks.`, [p.id]);
    }
    for (const c of p.checks) {
      if (c.trim().length < MIN_CHECK || VAGUE.test(c)) {
        weakParts.add(p.id);
        add("checkable-parts", "fail", `Part "${p.id}" has a check nobody can verify: "${c}". Say what to run or look at.`, [p.id]);
      }
    }
  }

  // Size bounds (only where a quote is known)
  for (const p of parts) {
    if (typeof p.quote !== "number") continue;
    if (options.minQuote !== undefined && p.quote < options.minQuote) add("size-bounds", "fail", `Part "${p.id}" quotes ${p.quote}, under the smallest task size (${options.minQuote}). Merge it into a neighbour.`, [p.id]);
    if (options.maxQuote !== undefined && p.quote > options.maxQuote) add("size-bounds", "fail", `Part "${p.id}" quotes ${p.quote}, over what a likely claimer may take (${options.maxQuote}). Split it.`, [p.id]);
  }

  // Balance
  let balanceRatio = 1;
  if (parts.length >= 2) {
    const values = parts.map(partValue);
    const max = Math.max(...values);
    const med = median(values);
    balanceRatio = med > 0 ? max / med : 1;
    const big = parts.filter((p) => partValue(p) === max).map((p) => p.id);
    if (balanceRatio > BALANCE_FAIL) add("balance", "fail", `The largest part is ${balanceRatio.toFixed(1)}x the median part. Split ${big.join(", ")}.`, big);
    else if (balanceRatio > BALANCE_WARN) add("balance", "warn", `The largest part is ${balanceRatio.toFixed(1)}x the median part. Consider splitting ${big.join(", ")}.`, big);
  }

  // Usable width
  const plan_schedule = order ? schedule(plan, options.joinsHours, options.integrationHours) : null;
  const firstWave = plan_schedule?.waves[1]?.length ?? 0;
  const widthNeeded = WIDTH_SHARE * target;
  if (plan_schedule && firstWave < widthNeeded) {
    add("usable-width", "warn", `Only ${firstWave} part${firstWave === 1 ? "" : "s"} can start at once, so this task can't keep ${target} people busy. Replace 'after' links with joins.`);
  }

  const score = Math.round(
    30 * (n ? covered.size / n : 0) +
    25 * (parts.length ? 1 - overlapping.size / parts.length : 0) +
    20 * clamp01((BALANCE_FAIL - balanceRatio) / (BALANCE_FAIL - BALANCE_WARN)) +
    15 * clamp01(firstWave / widthNeeded) +
    10 * (parts.length ? 1 - weakParts.size / parts.length : 0),
  );

  return { ok: !findings.some((f) => f.level === "fail"), score, findings, schedule: plan_schedule };
}
