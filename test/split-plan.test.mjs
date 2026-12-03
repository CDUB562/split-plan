// Run: node --test test/  (Node 22.6+ runs the TypeScript source directly; `npm run test:dist` runs it against the build)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { checkPlan, assign, seedFor, globsOverlap, globMatches, schedule } = await import(process.env.SPLIT_PLAN_DIST ? "../dist/index.js" : "../src/index.ts");

const example = JSON.parse(readFileSync(new URL("../examples/team-billing.plan.json", import.meta.url), "utf8"));
const examplePrefs = JSON.parse(readFileSync(new URL("../examples/team-billing.prefs.json", import.meta.url), "utf8"));
const clone = () => structuredClone(example);
const fails = (report, rule) => report.findings.filter((f) => f.rule === rule && f.level === "fail");
const warns = (report, rule) => report.findings.filter((f) => f.rule === rule && f.level === "warn");

test("the example plan passes with a perfect score", () => {
  const r = checkPlan(example, { target: 6 });
  assert.equal(r.ok, true, JSON.stringify(r.findings));
  assert.equal(r.score, 100);
  assert.deepEqual(r.schedule.waves[0], ["billing-schema", "get-plan", "checkout-api", "invoice-paid"]);
  assert.equal(r.schedule.waves[1].length, 6);
  assert.equal(r.schedule.finishHours, 4 + 8 + 8);
});

test("glob intersection", () => {
  assert.equal(globsOverlap("src/app/**", "src/app/billing/page.tsx"), true);
  assert.equal(globsOverlap("src/app/**", "src/app"), true);
  assert.equal(globsOverlap("src/*.ts", "src/a/b.ts"), false);
  assert.equal(globsOverlap("src/**/*.test.ts", "src/lib/a.ts"), false);
  assert.equal(globsOverlap("src/**/*.test.ts", "src/**/a.*"), true);
  assert.equal(globsOverlap("a/{b,c}/x.ts", "a/c/*"), true);
  assert.equal(globsOverlap("src/lib/email/receipt*.ts", "src/lib/email/*.tsx"), false);
  assert.equal(globsOverlap("a*b", "*c"), false);
  assert.equal(globsOverlap("a*", "*b"), true);
  assert.equal(globsOverlap("**", "anything/at/all.md"), true);
  assert.equal(globsOverlap("./src\\lib/x.ts", "/src/lib/x.ts"), true);
  assert.equal(globMatches("src/app/stripe/webhook/**", "src/app/stripe/webhook/route.ts"), true);
  assert.equal(globMatches("src/app/stripe/webhook/**", "src/app/stripe/other.ts"), false);
});

test("two parts that can touch the same file fail", () => {
  const p = clone();
  p.parts[3].owns = ["src/app/**"]; // the pricing page grabs all of src/app, including the API routes
  const r = checkPlan(p);
  assert.equal(r.ok, false);
  assert.equal(fails(r, "no-shared-files").length, 2); // clashes with webhook and checkout
  assert.ok(r.score < 100);
});

test("a loop in after links fails and has no schedule", () => {
  const p = clone();
  p.parts[0].after = ["checkout"];
  p.parts[1].after = ["webhook"];
  const r = checkPlan(p);
  assert.equal(fails(r, "no-loops").length, 1);
  assert.equal(r.schedule, null);
});

test("unknown after ids fail", () => {
  const p = clone();
  p.parts[0].after = ["ghost"];
  assert.match(fails(checkPlan(p), "no-loops")[0].message, /ghost/);
});

test("an uncovered parent check fails, and integration can cover it", () => {
  const p = clone();
  p.parts[4].covers = []; // receipts no longer covers check 3
  const r = checkPlan(p);
  assert.match(fails(r, "full-coverage")[0].message, /check 3/);
  p.integration.checks.push(3);
  assert.equal(fails(checkPlan(p), "full-coverage").length, 0);
});

test("joins: behaviour needs an implementer, schema doesn't, nothing twice", () => {
  const p = clone();
  p.parts[2].provides = []; // nobody implements get-plan
  assert.match(fails(checkPlan(p), "joins-closed")[0].message, /get-plan/);
  const q = clone();
  q.parts[1].provides.push("invoice-paid"); // implemented twice
  assert.match(fails(checkPlan(q), "joins-closed")[0].message, /more than one/);
  const s = clone();
  s.parts[0].uses.push("nope");
  assert.match(fails(checkPlan(s), "joins-closed")[0].message, /nope/);
  // billing-schema is used by three parts and implemented by none: fine, wave 0 delivers it whole.
  assert.equal(fails(checkPlan(example), "joins-closed").length, 0);
});

test("briefs must stand alone and checks must be checkable", () => {
  const p = clone();
  p.parts[0].brief = "Do the webhook.";
  p.parts[1].brief = "Finish the part above: add the checkout route the way the pricing page expects, with tests and all.";
  p.parts[2].checks = ["It works well"];
  p.parts[3].checks = [];
  const r = checkPlan(p);
  assert.equal(fails(r, "stand-alone-briefs").length, 2);
  assert.equal(fails(r, "checkable-parts").length, 2);
  assert.equal(r.ok, false);
});

test("head-count, balance and size bounds", () => {
  const two = clone();
  two.parts = two.parts.slice(0, 2);
  assert.equal(fails(checkPlan(two), "head-count").length, 1);

  const lopsided = clone();
  lopsided.parts[0].quote = 80; // median is 13, so 6x
  assert.equal(fails(checkPlan(lopsided), "balance").length, 1);
  lopsided.parts[0].quote = 40; // about 3x: warning only
  assert.equal(warns(checkPlan(lopsided), "balance").length, 1);

  const r = checkPlan(example, { minQuote: 10, maxQuote: 15 });
  assert.deepEqual(fails(r, "size-bounds").flatMap((f) => f.ids).sort(), ["pricing-page", "plan-lookup", "webhook"].sort());
});

test("after chains shrink the usable width and lengthen the critical path", () => {
  const p = clone();
  p.parts[1].after = ["webhook"];
  p.parts[3].after = ["checkout"];
  p.parts[5].after = ["pricing-page"];
  const r = checkPlan(p, { target: 6 });
  assert.equal(warns(r, "usable-width").length, 1);
  assert.deepEqual(r.schedule.criticalPath, ["webhook", "checkout", "pricing-page", "e2e"]);
  assert.equal(r.schedule.criticalHours, 32);
  assert.equal(r.schedule.waves.length, 5);
  assert.deepEqual(schedule(p).criticalPath, r.schedule.criticalPath);
});

test("malformed input never throws", () => {
  for (const bad of [null, 42, {}, { version: 1 }, { ...example, parts: [{ id: "x" }] }]) {
    const r = checkPlan(bad);
    assert.equal(r.ok, false);
    assert.equal(r.score, 0);
    assert.ok(r.findings.every((f) => f.rule === "shape"));
  }
  const dup = clone();
  dup.parts[1].id = "webhook";
  assert.match(checkPlan(dup).findings[0].message, /used twice/);
});

test("seed is stable under key order and changes with the close time", () => {
  const flip = (o) => Object.fromEntries(Object.entries(o).reverse());
  const reordered = { ...flip(example), parent: flip(example.parent), parts: example.parts.map(flip) };
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(example));
  const a = seedFor(example, "2026-12-01T18:00:00Z");
  assert.equal(a, seedFor(reordered, "2026-12-01T18:00:00.000Z"));
  assert.notEqual(a, seedFor(example, "2026-12-01T18:00:01Z"));
  assert.match(a, /^[0-9a-f]{32}$/);
});

const seed = seedFor(example, "2026-12-01T18:00:00Z");

test("the example assigns all six parts to six people, everyone's first choice", () => {
  const r = assign(example, examplePrefs.members, examplePrefs.prefs, { seed });
  assert.equal(r.people, 6);
  assert.deepEqual(r.leftovers, []);
  assert.ok(r.assignments.every((a) => a.rank === 1));
  assert.equal(r.assignments.find((a) => a.part === "webhook").member, "ana"); // ana's feature record beats cy
});

test("input order never changes the answer", () => {
  const base = assign(example, examplePrefs.members, examplePrefs.prefs, { seed });
  for (let k = 0; k < 5; k++) {
    const members = [...examplePrefs.members].sort(() => Math.random() - 0.5);
    const prefs = [...examplePrefs.prefs].sort(() => Math.random() - 0.5);
    assert.deepEqual(assign(example, members, prefs, { seed }), base);
  }
});

test("assigning more parts beats giving one person their first choice", () => {
  const members = [{ id: "a" }, { id: "b" }];
  const prefs = [
    { member: "a", part: "webhook", rank: 1 },
    { member: "a", part: "checkout", rank: 2 },
    { member: "b", part: "webhook", rank: 1 },
  ];
  const r = assign(example, members, prefs, { seed, maxPartsPerMember: 1 });
  assert.deepEqual(r.assignments.map((x) => `${x.part}:${x.member}`), ["webhook:b", "checkout:a"]);
});

test("caps, the poster and the value share are respected", () => {
  const members = [{ id: "poster" }, { id: "small", maxQuote: 10 }, { id: "solo" }];
  const prefs = [
    { member: "poster", part: "webhook", rank: 1 },
    { member: "small", part: "webhook", rank: 1 }, // 18 is over small's cap of 10
    { member: "small", part: "receipts", rank: 2 },
    { member: "solo", part: "checkout", rank: 1 },
    { member: "solo", part: "pricing-page", rank: 2 }, // 14 + 16 = 30 > 30% of 78
    { member: "solo", part: "plan-lookup", rank: 3 }, // 14 + 8 = 22 fits
  ];
  const r = assign(example, members, prefs, { seed, poster: "poster" });
  const got = Object.fromEntries(r.assignments.map((a) => [a.part, a.member]));
  assert.deepEqual(got, { checkout: "solo", "plan-lookup": "solo", receipts: "small" });
  assert.deepEqual(r.leftovers, ["webhook", "pricing-page", "e2e"]);
});

test("exact ties are settled by the seed, the same way every time", () => {
  const members = [{ id: "x" }, { id: "y" }];
  const prefs = [{ member: "x", part: "e2e", rank: 1 }, { member: "y", part: "e2e", rank: 1 }];
  const winners = new Set();
  for (const s of "abcdefghijklmnop") {
    const one = assign(example, members, prefs, { seed: s }).assignments[0].member;
    assert.equal(assign(example, members, prefs, { seed: s }).assignments[0].member, one);
    winners.add(one);
  }
  assert.deepEqual([...winners].sort(), ["x", "y"]);
});

test("bad preferences are refused", () => {
  const m = [{ id: "a" }];
  assert.throws(() => assign(example, m, [{ member: "z", part: "e2e", rank: 1 }], { seed }), /unknown member/);
  assert.throws(() => assign(example, m, [{ member: "a", part: "zz", rank: 1 }], { seed }), /unknown part/);
  assert.throws(() => assign(example, m, [{ member: "a", part: "e2e", rank: 4 }], { seed }), /Rank/);
  assert.throws(() => assign(example, m, [{ member: "a", part: "e2e", rank: 1 }, { member: "a", part: "webhook", rank: 1 }], { seed }), /rank 1 twice/);
  assert.throws(() => assign(example, m, [], { seed: "" }), /seed/);
});

test("twelve parts and a hundred people solve quickly", () => {
  const p = clone();
  p.parts = Array.from({ length: 12 }, (_, i) => ({ ...example.parts[i % 6], id: `p${i}`, owns: [`area${i}/**`], provides: [], covers: [i % 5] }));
  p.joins = p.joins.filter((j) => j.kind === "schema");
  p.parts.forEach((x) => (x.uses = ["billing-schema"]));
  const members = Array.from({ length: 100 }, (_, i) => ({ id: `m${String(i).padStart(3, "0")}` }));
  const prefs = members.flatMap((m, i) => [1, 2, 3].map((rank) => ({ member: m.id, part: `p${(i * 7 + rank * 5) % 12}`, rank })));
  const t = Date.now();
  const r = assign(p, members, prefs, { seed });
  assert.equal(r.assignments.length, 12);
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
});
