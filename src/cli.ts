#!/usr/bin/env node
// split-plan command line. Installed: `npx split-plan …`. From the source (Node 22.6+): `node src/cli.ts …`.
//   split-plan check plan.json [--target 8] [--min-quote 5] [--max-quote 25] [--json]
//   split-plan seed plan.json --closes 2026-12-01T18:00:00Z
//   split-plan assign plan.json prefs.json --seed <seed> [--poster id] [--json]
// prefs.json: { "members": [{ "id": "ana", "maxQuote": 25, "fit": { "feature": 0.9 } }],
//               "prefs": [{ "member": "ana", "part": "webhook", "rank": 1 }] }

import { readFileSync } from "node:fs";
import { assign } from "./assign.ts";
import { seedFor } from "./canonical.ts";
import { checkPlan } from "./validate.ts";
import type { Member, Preference, SplitPlan } from "./types.ts";

const USAGE = `Usage:
  split-plan check <plan.json> [--target N] [--min-quote X] [--max-quote X] [--json]
  split-plan seed <plan.json> --closes <ISO time>
  split-plan assign <plan.json> <prefs.json> --seed <seed> [--poster id] [--max-parts 1|2] [--max-share 0.3] [--json]`;

function flags(args: string[]): { positional: string[]; opts: Map<string, string> } {
  const positional: string[] = [];
  const opts = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) opts.set(a.slice(2), "true");
      else { opts.set(a.slice(2), next); i++; }
    } else positional.push(a);
  }
  return { positional, opts };
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Not a number: ${v}`);
  return n;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const { positional, opts } = flags(rest);
  const asJson = opts.get("json") === "true";

  if (command === "check" && positional[0]) {
    const report = checkPlan(readJson(positional[0]), {
      target: num(opts.get("target")),
      minQuote: num(opts.get("min-quote")),
      maxQuote: num(opts.get("max-quote")),
    });
    if (asJson) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`${report.ok ? "PASS" : "FAIL"}  score ${report.score}/100`);
      for (const f of report.findings) console.log(`  ${f.level.padEnd(4)}  ${f.rule.padEnd(18)}  ${f.message}`);
      const s = report.schedule;
      if (s) {
        s.waves.forEach((w, i) => w.length && console.log(`  wave ${i}${i === 0 ? " (joins)" : ""}: ${w.join(", ")}`));
        console.log(`  critical path: ${s.criticalPath.join(" -> ")} (${s.criticalHours} h); finish about ${s.finishHours} h if every part is claimed at once`);
      }
    }
    return report.ok ? 0 : 1;
  }

  if (command === "seed" && positional[0] && opts.get("closes")) {
    console.log(seedFor(readJson(positional[0]), opts.get("closes")!));
    return 0;
  }

  if (command === "assign" && positional[0] && positional[1] && opts.get("seed")) {
    const plan = readJson(positional[0]) as SplitPlan;
    const report = checkPlan(plan);
    if (!report.ok) {
      console.error("The plan fails the rule book. Run `split-plan check` first.");
      return 1;
    }
    const input = readJson(positional[1]) as { members: Member[]; prefs: Preference[] };
    const result = assign(plan, input.members, input.prefs, {
      seed: opts.get("seed")!,
      poster: opts.get("poster"),
      maxPartsPerMember: num(opts.get("max-parts")),
      maxValueShare: num(opts.get("max-share")),
    });
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else {
      for (const a of result.assignments) console.log(`  ${a.part.padEnd(20)} -> ${a.member} (choice ${a.rank})`);
      if (result.leftovers.length) console.log(`  open to first-come: ${result.leftovers.join(", ")}`);
      console.log(`  ${result.people} people, seed ${result.seed}`);
    }
    return 0;
  }

  console.error(USAGE);
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
