// The Split Plan format, version 1. See ../README.md and docs/SPEC-SPLIT-TASKS-2026-11.md §3.

export type Size = "S" | "M" | "L";
export type JoinKind = "function" | "api" | "schema" | "event" | "file";

/** A meeting point between parts, fixed (frozen) before parallel work starts. */
export type Join = {
  id: string;
  kind: JoinKind;
  /** What the join is, precisely enough to build against: a signature, a route and body, columns. */
  spec: string;
};

export type Part = {
  id: string;
  title: string;
  /** Must stand on its own: a stranger can do the part from this alone. */
  brief: string;
  /** The part's own acceptance checks. */
  checks: string[];
  /** Indexes into parent.checks that this part helps satisfy. */
  covers: number[];
  /** File globs only this part may change, e.g. "src/app/billing/**". */
  owns: string[];
  /** Join ids this part builds against. */
  uses: string[];
  /** Join ids this part implements. */
  provides: string[];
  /** Part ids that must be accepted before this one can start. Keep this rare: prefer a join. */
  after: string[];
  /** Task class, as the quote engine names it (feature, bug, test, docs, ...). */
  class: string;
  size: Size;
  /** Optional price from a quote engine. Used for balance, caps and the value limit. */
  quote?: number;
  /** Optional promised hours. Defaults by size: S 4, M 8, L 24. */
  hours?: number;
};

export type SplitPlan = {
  version: 1;
  parent: { title: string; brief: string; checks: string[] };
  joins: Join[];
  parts: Part[];
  /** Indexes into parent.checks that only the integration part can prove. */
  integration: { checks: number[] };
};

export type Level = "pass" | "warn" | "fail";

export type Finding = {
  rule: RuleId;
  level: Level;
  /** One plain sentence. Empty when the rule passed. */
  message: string;
  /** Part or join ids the finding is about. */
  ids?: string[];
};

export type RuleId =
  | "shape"
  | "no-loops"
  | "full-coverage"
  | "no-shared-files"
  | "joins-closed"
  | "stand-alone-briefs"
  | "checkable-parts"
  | "size-bounds"
  | "balance"
  | "usable-width"
  | "head-count";

export type Schedule = {
  /** waves[0] is the joins wave (empty when the plan has no joins); later waves hold part ids. */
  waves: string[][];
  /** The longest chain of `after` links, as part ids. */
  criticalPath: string[];
  /** Promised hours along the critical path, parts only. */
  criticalHours: number;
  /** Joins + critical path + integration, if every part is claimed at once. */
  finishHours: number;
};

export type Report = {
  /** True when no rule failed. Warnings do not block. */
  ok: boolean;
  /** 0 to 100: coverage 30, no-overlap 25, balance 20, width 15, brief quality 10. */
  score: number;
  findings: Finding[];
  /** Null when the plan has a loop or is malformed. */
  schedule: Schedule | null;
};

export type CheckOptions = {
  /** How many people the poster hopes to use. Default: number of parts, at most 10. */
  target?: number;
  /** Smallest acceptable part quote (the S floor). Checked only for parts with a quote. */
  minQuote?: number;
  /** Largest part quote a likely claimer may take (new-provider cap). Checked only with a quote. */
  maxQuote?: number;
  /** Promised hours for the joins part. Default 4. */
  joinsHours?: number;
  /** Promised hours for the integration part. Default 8. */
  integrationHours?: number;
};

// ---- assignment ----

export type Member = {
  id: string;
  /** Largest part value this member may take (their new-provider cap). Null or absent: no limit. */
  maxQuote?: number | null;
  /** Track record per task class, 0 to 1 (e.g. first-pass acceptance rate). Absent: 0. */
  fit?: Record<string, number>;
};

/** A member's ranking of one part: 1 is their first choice. Up to 3 per member. */
export type Preference = { member: string; part: string; rank: 1 | 2 | 3 };

export type AssignOptions = {
  /** Published before the preference window opens. See seedFor(). */
  seed: string;
  /** Member who posted the task: never assigned. */
  poster?: string;
  /** Most parts one member may take. Default 2. */
  maxPartsPerMember?: number;
  /** Most of the split's total value one member may hold, 0 to 1. Default 0.3. A member may always take one part. */
  maxValueShare?: number;
};

export type Assignment = { part: string; member: string; rank: number };

export type AssignResult = {
  seed: string;
  /** In plan part order. */
  assignments: Assignment[];
  /** Parts nobody eligible ranked: they open to normal first-come claiming. */
  leftovers: string[];
  /** Distinct members assigned. */
  people: number;
};
