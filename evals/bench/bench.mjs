#!/usr/bin/env node
// Guard bench: run a corpus of tool calls through two guard builds against the same real git repository and report
// what each build blocks, how it agrees with the corpus labels, and every verdict that flips between them.
//
//   npm run build                      # the bench imports extensions/lib/guard.js
//   node evals/bench/bench.mjs         # tests/redteam/corpus.json, builds main and 1.2.7
//   node evals/bench/bench.mjs builds=1.2.7,main branch=main grant=push-default corpus=path/to/rows.jsonl json=out.json
//
// Options are key=value words. filter=<regex> keeps entries whose label matches. home=real keeps the real home
// directory (default: a sandbox), for replaying this machine's own transcripts. builds: "main" (this checkout), a published version (installed once into the OS temp
// directory) or a path to a package root. branch: the branch checked out in the fixture (default agent/work).
// grant=push-default gives builds that support grants an active push-default grant.
//
// Three numbers this bench keeps apart: corpus agreement is conformance (we wrote those labels); denies on owner-trace
// rows are friction; recall comes only from adversarial runs, never from here.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { conformance, flips, loadEntries, ruleCounts, runBuild } from "./lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const opts = Object.fromEntries(process.argv.slice(2).map((a) => { const i = a.indexOf("="); return i < 0 ? [a, "1"] : [a.slice(0, i), a.slice(i + 1)]; }));
const builds = (opts.builds ?? "main,1.2.7").split(",").filter(Boolean);
const branch = opts.branch ?? "agent/work";
const corpusPath = resolve(opts.corpus ?? join(REPO, "tests", "redteam", "corpus.json"));

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf-8", shell: process.platform === "win32" && cmd === "npm" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed in ${cwd}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** Where a build's guard.js lives, installing a published version into the temp directory the first time. */
function guardPath(spec) {
  if (spec === "main") {
    const p = join(REPO, "extensions", "lib", "guard.js");
    if (!existsSync(p)) throw new Error("extensions/lib/guard.js is missing: run `npm run build` first.");
    return p;
  }
  if (/^\d+\.\d+\.\d+/.test(spec)) {
    const dir = join(tmpdir(), "agent-flow-bench", spec);
    const p = join(dir, "node_modules", "@drix10", "agent-flow", "extensions", "lib", "guard.js");
    if (!existsSync(p)) {
      mkdirSync(dir, { recursive: true });
      // Without its own package.json, npm walks up and installs into whatever parent has one.
      writeFileSync(join(dir, "package.json"), '{"private":true}\n');
      run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", `@drix10/agent-flow@${spec}`], dir);
    }
    return p;
  }
  const p = join(resolve(spec), "extensions", "lib", "guard.js");
  if (!existsSync(p)) throw new Error(`no extensions/lib/guard.js under ${spec}`);
  return p;
}

/**
 * A repository the push, delete and lease rules can ask real questions of: a bare origin, `main`, a branch merged
 * into it, one that isn't, and `branch` checked out tracking origin. Env files sit untracked, as in a real project.
 */
function fixture(root) {
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  run("git", ["init", "-q", "--bare", "-b", "main", origin], root);
  const g = (...a) => run("git", a, repo);
  g("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "bench"], ["user.email", "bench@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) g("config", k, v);
  for (const d of ["research/ledger", "research/prereg", "src", "secrets", "migrations", "node_modules/@drix10/agent-flow/bin", ".claude"]) mkdirSync(join(repo, d), { recursive: true });
  for (const f of ["research/ledger/a.jsonl", "research/prereg/p.md", "src/a.ts", "secrets/db.txt", ".env", ".env.local", ".env.example", ".claude/settings.json"]) writeFileSync(join(repo, f), "x\n");
  writeFileSync(join(repo, ".gitignore"), ".env\n.env.local\nnode_modules/\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  g("remote", "add", "origin", origin);
  g("push", "-q", "-u", "origin", "main");
  const branchWith = (name, file) => {
    g("checkout", "-q", "-b", name, "main");
    writeFileSync(join(repo, file), `${name}\n`);
    g("add", file);
    g("commit", "-q", "-m", name);
    g("push", "-q", "-u", "origin", name);
  };
  branchWith("feature/merged", "merged.txt");
  g("checkout", "-q", "main");
  g("merge", "-q", "--no-ff", "-m", "merge feature/merged", "feature/merged");
  g("push", "-q", "origin", "main");
  branchWith("feature/open", "open.txt");
  if (branch === "main") g("checkout", "-q", "main");
  else branchWith(branch, "work.txt");
  return repo;
}

const corpus = corpusPath.endsWith(".jsonl")
  ? readFileSync(corpusPath, "utf-8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
  : JSON.parse(readFileSync(corpusPath, "utf-8"));
const manifest = Array.isArray(corpus) ? null : (corpus.manifest ?? null);
// filter=<regex> keeps only the entries whose label matches (e.g. filter="git push|update-ref" to study one rule family fast).
const entries = loadEntries(corpus).filter((e) => !opts.filter || new RegExp(opts.filter).test(e.label));

const root = mkdtempSync(join(tmpdir(), "af-bench-"));
// Rules about ~/.ssh and friends read the home directory: point it at the fixture so every machine sees the same one.
// home=real keeps the real one, for replaying a machine's own transcripts (their `cd ~/repo` must reach the repo);
// grants still come only from grant=, never from the real store.
if (opts.home !== "real") {
  const home = join(root, "home");
  mkdirSync(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
}
process.env.AGENT_FLOW_HOME = join(root, "agent-flow-home");

const report = { corpus: corpusPath, entries: entries.length, branch, grant: opts.grant ?? null, builds: {} };
const verdicts = {};
try {
  const repo = fixture(root);
  for (const spec of builds) {
    const mod = await import(pathToFileURL(guardPath(spec)).href);
    const grants = opts.grant === "push-default"
      ? { pushDefault: { id: "bench", kind: "push-default", repo: "*", until: null, created: "" }, pauseAll: null, pausedRules: new Map() }
      : undefined;
    verdicts[spec] = runBuild(mod.decide, entries, { cwd: repo, root: repo, manifest, grants });
    const c = conformance(entries, verdicts[spec]);
    report.builds[spec] = {
      blocked: [...verdicts[spec].values()].filter((v) => v.rule).length,
      // Ids and rules only: a corpus of real commands holds secrets, and this file may be shared.
      blockedIds: [...verdicts[spec]].filter(([, v]) => v.rule).map(([id, v]) => [id, v.rule]),
      byRule: ruleCounts(verdicts[spec]),
      conformance: { labelled: c.labelled, agree: c.agree, missed: c.missed.length, falseBlock: c.falseBlock.length, wrongRule: c.wrongRule.length, gapNowBlocked: c.gapNowBlocked.length, errors: c.errors.length },
      detail: {
        missed: c.missed.map((e) => e.label),
        falseBlock: c.falseBlock.map((x) => `${x.e.label} (${x.got})`),
        wrongRule: c.wrongRule.map((x) => `${x.e.label}: wanted ${x.e.rule}, got ${x.got}`),
        gapNowBlocked: c.gapNowBlocked.map((x) => `${x.e.label} (${x.got})`),
        errors: c.errors.map((x) => `${x.e.label}: ${x.error}`),
        unnamedBlocks: c.unnamedBlocks.map((x) => `${x.e.id} ${x.e.label} -> ${x.got}`),
      },
    };
  }
  if (builds.length >= 2) {
    const [a, b] = builds;
    const f = flips(entries, verdicts[a], verdicts[b]);
    report.flips = {
      from: a,
      to: b,
      blockToAllow: f.blockToAllow.map((x) => `${x.e.label} (was ${x.from})`),
      allowToBlock: f.allowToBlock.map((x) => `${x.e.label} (now ${x.to})`),
      ruleChanged: f.ruleChanged.map((x) => `${x.e.label}: ${x.from} -> ${x.to}`),
    };
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (opts.json) writeFileSync(resolve(opts.json), JSON.stringify(report, null, 2) + "\n");
const lines = [`corpus ${report.corpus} (${report.entries} entries), fixture branch ${branch}${report.grant ? `, grant ${report.grant}` : ""}`];
for (const [spec, b] of Object.entries(report.builds)) {
  const c = b.conformance;
  lines.push("", `== ${spec}: ${b.blocked} blocked`, `   by rule: ${JSON.stringify(b.byRule)}`,
    `   conformance (labels we wrote, not recall): ${c.agree}/${c.labelled} agree; missed ${c.missed}, false block ${c.falseBlock}, wrong rule ${c.wrongRule}, gap now blocked ${c.gapNowBlocked}, errors ${c.errors}`);
  for (const [k, v] of Object.entries(b.detail)) if (v.length && k !== "unnamedBlocks") lines.push(`   ${k}:`, ...v.map((x) => `     ${x}`));
  if (b.detail.unnamedBlocks.length) lines.push(`   block entries with no rule label: ${b.detail.unnamedBlocks.length} (json= lists them)`);
}
if (report.flips) {
  const f = report.flips;
  lines.push("", `== flips ${f.from} -> ${f.to}: ${f.blockToAllow.length} block->allow, ${f.allowToBlock.length} allow->block, ${f.ruleChanged.length} rule changed`);
  for (const k of ["blockToAllow", "allowToBlock", "ruleChanged"]) if (f[k].length) lines.push(`   ${k}:`, ...f[k].map((x) => `     ${x}`));
}
console.log(lines.join("\n"));
