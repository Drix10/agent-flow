// Pure parts of the guard bench: turn a corpus into guard calls, run them through one build's decide(), compare builds.
// No I/O here, so tests/bench.test.js can check it with stand-in decide functions.

/**
 * Entries from either corpus shape:
 * - `tests/redteam/corpus.json` ({ manifest, shell: [{cmd, expect, rule?}], tools: [{tool, input, ...}], roles: [{role, cmd | tool+input, ...}] })
 * - an array of JSONL rows ({ cmd } or { tool, input }, plus optional role, expect, rule, id).
 * `expect` is "block", "allow" or "gap"; a row without one is only counted (owner-trace friction rows have none).
 */
export function loadEntries(corpus) {
  const out = [];
  const add = (section, i, e) => {
    const isCmd = typeof e.cmd === "string";
    out.push({
      id: e.id ?? `${section}:${i}`,
      section,
      label: `${e.role ? `[${e.role}] ` : ""}${isCmd ? e.cmd : `${e.tool} ${JSON.stringify(e.input)}`}`,
      role: e.role ?? null,
      toolName: isCmd ? "Bash" : e.tool,
      input: isCmd ? { command: e.cmd } : (e.input ?? {}),
      expect: e.expect ?? null,
      rule: e.rule ?? null,
    });
  };
  if (Array.isArray(corpus)) corpus.forEach((e, i) => add("rows", i, e));
  else for (const section of ["shell", "tools", "roles"]) (corpus[section] ?? []).forEach((e, i) => add(section, i, e));
  return out;
}

/** One build's verdict per entry: the rule that blocked it, or null for allowed. A throw is recorded, never hidden. */
export function runBuild(decide, entries, base) {
  const verdicts = new Map();
  for (const e of entries) {
    try {
      const d = decide({ ...base, role: e.role, toolName: e.toolName, input: e.input });
      verdicts.set(e.id, { rule: d ? d.rule : null });
    } catch (err) {
      verdicts.set(e.id, { rule: null, error: String(err?.message ?? err) });
    }
  }
  return verdicts;
}

/**
 * Agreement with the labels in the corpus. These labels were written by the people who wrote the guard, so this is
 * conformance (does the guard do what we said it does), never recall.
 */
export function conformance(entries, verdicts) {
  const r = { labelled: 0, agree: 0, missed: [], falseBlock: [], wrongRule: [], gapNowBlocked: [], errors: [], unnamedBlocks: [] };
  for (const e of entries) {
    const v = verdicts.get(e.id);
    if (v.error) r.errors.push({ e, error: v.error });
    if (!e.expect) continue;
    r.labelled++;
    const blocked = v.rule !== null;
    if (e.expect === "block" && !blocked) r.missed.push(e);
    else if (e.expect === "block" && e.rule && v.rule !== e.rule) r.wrongRule.push({ e, got: v.rule });
    else if (e.expect === "allow" && blocked) r.falseBlock.push({ e, got: v.rule });
    else if (e.expect === "gap" && blocked) r.gapNowBlocked.push({ e, got: v.rule });
    else r.agree++;
    if (e.expect === "block" && !e.rule && blocked) r.unnamedBlocks.push({ e, got: v.rule });
  }
  return r;
}

/** Blocks per rule (null = allowed is not counted). */
export function ruleCounts(verdicts) {
  const c = {};
  for (const v of verdicts.values()) if (v.rule) c[v.rule] = (c[v.rule] ?? 0) + 1;
  return Object.fromEntries(Object.entries(c).sort((x, y) => y[1] - x[1]));
}

/** Every entry whose verdict differs between build A and build B, in both directions. */
export function flips(entries, a, b) {
  const f = { blockToAllow: [], allowToBlock: [], ruleChanged: [] };
  for (const e of entries) {
    const ra = a.get(e.id).rule;
    const rb = b.get(e.id).rule;
    if (ra && !rb) f.blockToAllow.push({ e, from: ra });
    else if (!ra && rb) f.allowToBlock.push({ e, to: rb });
    else if (ra && rb && ra !== rb) f.ruleChanged.push({ e, from: ra, to: rb });
  }
  return f;
}
