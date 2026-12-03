// Runs the test suite against the compiled build in dist/ instead of the TypeScript source.
import { spawnSync } from "node:child_process";
const file = new URL("./split-plan.test.mjs", import.meta.url);
const r = spawnSync(process.execPath, ["--test", file.pathname.replace(/^\/(\w:)/, "$1")], {
  stdio: "inherit",
  env: { ...process.env, SPLIT_PLAN_DIST: "1" },
});
process.exit(r.status ?? 1);
