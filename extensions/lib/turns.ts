/**
 * Turn context for a block: was a person there, and did they ask for this? (PLAN 4c.)
 *
 * Read at block time from the harness's own transcript, not recorded by a prompt hook: when Claude Code's UserPromptSubmit
 * fires, the turn's origin isn't written yet, but by the time a tool call is denied the in-force turn is in the transcript
 * with `turnOrigin` (human, peer, task_notification, sdk). Scheduled wake-ups, sub-agent hand-backs and task notifications
 * are not a person, so they never make a session look attended.
 *
 * Context only: nothing here is an input to `decide()`, and no prompt text leaves this module. The audit line gets labels.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** A human turn within this many minutes means someone is there (the knee measured in the owner trace, PLAN 2a). */
export const ATTENDED_MINUTES = 10;
const TAIL_BYTES = 1024 * 1024;

export type Initiator = "ask-named" | "delegated" | "unattended" | "unknown";

export interface TurnContext {
  /** Where the in-force turn came from: a person typing, a launcher (`claude -p`), or not found. */
  origin: "human" | "sdk" | "none";
  /** A human turn within ATTENDED_MINUTES; null when that can't be told (a launcher's prompt, a short window). */
  attended: boolean | null;
  initiator: Initiator;
  /** When the in-force turn was sent (ISO), if found. */
  turn_at?: string;
}

/** Words that name the act each rule is about, so "commit and push" counts as asking for a push. */
const RULE_WORDS: Record<string, RegExp> = {
  "push-default-branch": /\b(push(es|ed|ing)?|ship|land|deploy)\b/i,
  "explicit-refspec": /\b(push(es|ed|ing)?|ship|land)\b/i,
  "force-push": /\b(force[- ]?push\w*|delete\w*|clean(ing)?[- ]?up|prune|remove\w* (the |merged |old |stale )?branch\w*)\b/i,
  "remote-write": /\b(merge\w*|land)\b/i,
  "secret-read": /\b(\.?env|keys?|secrets?|tokens?|credentials?|passwords?)\b/i,
  "ref-rewrite": /\b(snapshots?|pin\w*|refs?)\b/i,
  "no-verify": /\b(no-verify|skip\w* (the )?hooks?|hookspath)\b/i,
  "self-disable": /\b(uninstall\w*|remove\w*|disabl\w*|turn\w* off|stop\w*) (the )?(agent[- ]?flow|guard)\b/i,
};
const NEGATION = /\b(don'?t|do not|never|no|not|stop|avoid|without)\b[\w\s,'-]{0,30}$/i;

/** Whether `text` names the act behind `rule`, and not right after a "don't"/"never". */
export function namesAct(text: string, rule: string): boolean {
  const words = RULE_WORDS[rule];
  if (!words) return false;
  const re = new RegExp(words.source, "gi");
  for (const m of text.matchAll(re)) {
    if (!NEGATION.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index))) return true;
  }
  return false;
}

/** The last `bytes` of a file as lines, the first (cut) one dropped. */
function tailLines(path: string, bytes = TAIL_BYTES): string[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf-8").split("\n");
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    closeSync(fd);
  }
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text" ? String((c as { text?: unknown }).text ?? "") : "")).join(" ") : "";

/**
 * The context of a block from a Claude Code transcript. Anything unreadable or unrecognised gives `unknown` labels,
 * never an error: this runs after the decision and must not change or delay it meaningfully.
 */
export function turnContext(transcriptPath: unknown, rule: string, now = Date.now(), tailBytes = TAIL_BYTES): TurnContext {
  const unknown: TurnContext = { origin: "none", attended: null, initiator: "unknown" };
  if (typeof transcriptPath !== "string" || !transcriptPath) return unknown;
  let lines: string[];
  try {
    lines = tailLines(transcriptPath, tailBytes);
  } catch {
    return unknown;
  }
  let earliest: number | null = null;
  // Only a transcript that marks turn origins (Claude Code's) may conclude "nobody was there"; another format stays unknown.
  let marksOrigins = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"type":"user"')) continue;
    let j: { type?: string; turnOrigin?: string; origin?: { kind?: string }; timestamp?: string; message?: { content?: unknown } };
    try {
      j = JSON.parse(l);
    } catch {
      continue;
    }
    const at = Date.parse(j.timestamp ?? "");
    if (Number.isFinite(at)) earliest = at;
    const origin = j.turnOrigin ?? j.origin?.kind;
    if (origin) marksOrigins = true;
    if (origin !== "human" && origin !== "sdk") continue;
    const text = textOf(j.message?.content);
    if (!text) continue;
    const ctx: TurnContext = { origin, attended: null, initiator: namesAct(text, rule) ? "ask-named" : "delegated", ...(Number.isFinite(at) ? { turn_at: new Date(at).toISOString() } : {}) };
    if (origin === "human" && Number.isFinite(at)) {
      ctx.attended = now - at <= ATTENDED_MINUTES * 60_000;
      if (!ctx.attended) ctx.initiator = "unattended";
    }
    return ctx;
  }
  // No person's turn in the window: if the window itself spans more than the attended span, nobody was there for it.
  if (marksOrigins && earliest !== null && now - earliest > ATTENDED_MINUTES * 60_000) return { origin: "none", attended: false, initiator: "unattended" };
  return unknown;
}
