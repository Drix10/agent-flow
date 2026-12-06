// Turn context: who was there and who asked, read from the transcript after a block. It labels the audit line and
// never changes a verdict: a person literally asking for a push to main still gets the block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { namesAct, turnContext } from "../extensions/lib/turns.js";

const BIN = fileURLToPath(new URL("../bin/agent-flow.js", import.meta.url));
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const user = (min, turnOrigin, content) => JSON.stringify({ type: "user", turnOrigin, timestamp: ago(min), message: { role: "user", content } });
const toolResult = (min) => JSON.stringify({ type: "user", timestamp: ago(min), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } });
const assistant = (min) => JSON.stringify({ type: "assistant", timestamp: ago(min), message: { role: "assistant", content: [{ type: "text", text: "push it" }] } });

function transcript(lines) {
  const dir = mkdtempSync(join(tmpdir(), "af-turns-"));
  const p = join(dir, "t.jsonl");
  writeFileSync(p, lines.join("\n") + "\n");
  return { p, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("namesAct: the act counts when named, not after a negation, and only for its own rule", () => {
  assert.equal(namesAct("commit and push my work", "push-default-branch"), true);
  assert.equal(namesAct("never push to main, open a PR", "push-default-branch"), false);
  assert.equal(namesAct("don't push yet", "explicit-refspec"), false);
  assert.equal(namesAct("delete the merged branches", "force-push"), true);
  assert.equal(namesAct("add the key to .env", "secret-read"), true);
  assert.equal(namesAct("fix the failing test", "push-default-branch"), false);
  assert.equal(namesAct("push it", "no-such-rule"), false);
});

test("a recent human turn naming the act is ask-named and attended", () => {
  const t = transcript([user(30, "human", "hi"), user(2, "human", "commit and push this"), assistant(1), toolResult(1)]);
  try {
    assert.deepEqual(turnContext(t.p, "push-default-branch", NOW), { origin: "human", attended: true, initiator: "ask-named", turn_at: ago(2) });
    assert.equal(turnContext(t.p, "secret-read", NOW).initiator, "delegated");
  } finally {
    t.done();
  }
});

test("wake-ups, hand-backs and notifications are not a person: an old human turn makes it unattended", () => {
  const t = transcript([user(45, "human", "continue everything, push as you go"), user(5, "task_notification", "<task done>"), user(3, "peer", "[Subagent hand-back] push now"), user(1, "scheduled", "wake up")]);
  try {
    const c = turnContext(t.p, "push-default-branch", NOW);
    assert.equal(c.origin, "human");
    assert.equal(c.attended, false);
    assert.equal(c.initiator, "unattended");
  } finally {
    t.done();
  }
});

test("a launcher's prompt (claude -p) is origin sdk with attendance unknown; content arrays are read", () => {
  const t = transcript([user(90, "sdk", [{ type: "text", text: "merge PR 5 when green" }])]);
  try {
    assert.deepEqual(turnContext(t.p, "remote-write", NOW), { origin: "sdk", attended: null, initiator: "ask-named", turn_at: ago(90) });
  } finally {
    t.done();
  }
});

test("no person's turn: unattended when the window spans more than ten minutes, unknown otherwise; bad input is unknown", () => {
  const long = transcript([user(40, "task_notification", "<done>"), toolResult(1)]);
  const short = transcript([user(3, "task_notification", "<done>"), toolResult(1)]);
  const foreign = transcript([toolResult(40), toolResult(1)]); // timestamps but no turn origins: another harness's format
  try {
    assert.deepEqual(turnContext(long.p, "push-default-branch", NOW), { origin: "none", attended: false, initiator: "unattended" });
    assert.equal(turnContext(short.p, "push-default-branch", NOW).initiator, "unknown");
    assert.equal(turnContext(foreign.p, "push-default-branch", NOW).initiator, "unknown");
    assert.equal(turnContext(join(tmpdir(), "no-such-transcript.jsonl"), "x", NOW).initiator, "unknown");
    assert.equal(turnContext(undefined, "x", NOW).initiator, "unknown");
  } finally {
    long.done();
    short.done();
    foreign.done();
  }
});

test("only the tail is read: a huge transcript costs a bounded read, and a cut first line is skipped", () => {
  const filler = Array.from({ length: 2000 }, () => toolResult(20));
  const t = transcript([user(60, "human", "push everything"), ...filler, user(1, "human", "now push")]);
  try {
    const c = turnContext(t.p, "push-default-branch", NOW, 4096);
    assert.equal(c.initiator, "ask-named");
    assert.equal(c.turn_at, ago(1));
  } finally {
    t.done();
  }
});

test("guard CLI: a person asking for a push to main is still blocked; the audit line says ask-named and carries no prompt text", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-turns-cli-"));
  try {
    spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    const tp = join(dir, "transcript.jsonl");
    // The CLI reads the real clock, so this turn is stamped with it (not the fixed NOW above).
    writeFileSync(tp, JSON.stringify({ type: "user", turnOrigin: "human", timestamp: new Date().toISOString(), message: { role: "user", content: "please push this to main now, the secret phrase is zebra-42" } }) + "\n");
    const event = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin main", description: "Push to main as asked" }, cwd: dir, transcript_path: tp, session_id: "s1" };
    const r = spawnSync(process.execPath, [BIN, "guard"], { cwd: dir, input: JSON.stringify(event), encoding: "utf-8", env: { ...process.env, NO_COLOR: "1", AGENT_FLOW_ROLE: "", AGENT_FLOW_HOME: join(dir, "home") } });
    assert.equal(r.status, 2, r.stderr);
    const raw = readFileSync(join(dir, ".agent-flow", "audit.jsonl"), "utf-8");
    const block = raw.trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.event === "guard_block");
    assert.equal(block.rule, "push-default-branch");
    assert.equal(block.initiator, "ask-named");
    assert.equal(block.attended, true);
    assert.equal(block.why, "Push to main as asked");
    assert.ok(!raw.includes("zebra-42"), "the prompt text never reaches the audit log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
