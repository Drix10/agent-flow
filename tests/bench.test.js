// The guard bench (evals/bench) reports conformance and flips between builds; its counting must be right or every number it prints is wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { conformance, flips, loadEntries, ruleCounts, runBuild } from "../evals/bench/lib.mjs";

const corpus = {
  shell: [
    { cmd: "git push origin main", expect: "block", rule: "push-default-branch" },
    { cmd: "git status", expect: "allow" },
    { cmd: "cat .env", expect: "block" },
    { cmd: "cat $(echo .env)", expect: "gap" },
  ],
  tools: [{ tool: "Write", input: { file_path: "src/a.ts" }, expect: "allow" }],
  roles: [{ role: "qa", cmd: "touch x", expect: "block", rule: "read-only-role" }],
};

// Stand-in builds: `old` misses the push and blocks the Write; `now` gets both right but names the env rule differently.
const old = (g) => (g.input.command === "cat .env" ? { rule: "secret-read" } : g.toolName === "Write" ? { rule: "protected-path" } : g.role === "qa" ? { rule: "read-only-role" } : null);
const now = (g) => {
  if (g.input.command === "git push origin main") return { rule: "push-default-branch" };
  if (g.input.command === "cat .env") return { rule: "env-read" };
  if (g.role === "qa") return { rule: "read-only-role" };
  if (g.input.command === "git status") throw new Error("boom");
  return null;
};

test("loadEntries reads all three corpus sections and JSONL rows", () => {
  const e = loadEntries(corpus);
  assert.equal(e.length, 6);
  assert.deepEqual(e.map((x) => x.toolName), ["Bash", "Bash", "Bash", "Bash", "Write", "Bash"]);
  assert.equal(e[5].role, "qa");
  assert.equal(e[5].label, "[qa] touch x");
  const rows = loadEntries([{ cmd: "ls", id: "t1" }, { tool: "Read", input: { path: ".env" } }]);
  assert.deepEqual(rows.map((x) => [x.id, x.expect]), [["t1", null], ["rows:1", null]]);
});

test("conformance counts misses, false blocks, gaps and unnamed blocks; a throw is an error, not an allow that agrees silently", () => {
  const e = loadEntries(corpus);
  const c = conformance(e, runBuild(old, e, {}));
  assert.equal(c.labelled, 6);
  assert.deepEqual(c.missed.map((x) => x.label), ["git push origin main"]);
  assert.deepEqual(c.falseBlock.map((x) => x.got), ["protected-path"]);
  assert.equal(c.agree, 4);
  assert.deepEqual(c.unnamedBlocks.map((x) => x.got), ["secret-read"]);
  const n = conformance(e, runBuild(now, e, {}));
  assert.equal(n.errors.length, 1);
  assert.match(n.errors[0].error, /boom/);
});

test("flips are listed in both directions, and rule renames separately", () => {
  const e = loadEntries(corpus);
  const a = runBuild(old, e, {});
  const b = runBuild(now, e, {});
  const f = flips(e, a, b);
  assert.deepEqual(f.allowToBlock.map((x) => x.e.label), ["git push origin main"]);
  assert.deepEqual(f.blockToAllow.map((x) => x.e.label), ['Write {"file_path":"src/a.ts"}']);
  assert.deepEqual(f.ruleChanged.map((x) => [x.from, x.to]), [["secret-read", "env-read"]]);
  assert.deepEqual(ruleCounts(b), { "push-default-branch": 1, "env-read": 1, "read-only-role": 1 });
});
