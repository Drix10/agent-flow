# Guard rebuild: handoff

Read this first, then [PLAN.md](PLAN.md) (the design and the reasons) and [evidence/](evidence/) (the audits and critiques behind it).
Nothing here is released: `package.json` is still 1.2.7 and the changes sit under `[Unreleased]` in `CHANGELOG.md`.

## Where it stands

Stage 1 and Stage 2 of the plan are mostly built, test-first, on `main`. Baseline at 05a11ef (Dec 6): `npm run lint`
clean, `npm test` 548 pass, 0 fail, 2 skipped (about 7 minutes on Windows); CI green on 3 OSes x Node 20/22. What is
missing is the context layer (turn record and initiator), the harness adapters, the honest `status` tiers, the docs, the
groundwork and the release gates.

What `main` holds is a minor release, not a patch: hole fixes plus Stage 2 relaxations (merged-branch delete, role-less
`gh pr merge`), new always-on blocks (credential stores, self-protection) and new commands. The three pure security
fixes (b4c222d quoting/CRLF, ed60830 manifest floor, 0444875 git config) cherry-pick cleanly onto `release/1.2.7`
(only `CHANGELOG.md` conflicts), so a 1.2.8 backport is the fast way to ship them; the owner chooses.

### Measurement rules (for the groundwork bench)

Report three numbers and never merge them: corpus agreement (`tests/redteam/corpus.json`, labels written by us, so it
is conformance, not recall), owner-trace friction (denies on delegated work), and recall (only from the adversarial run
in PLAN section 7). The bench fixture is a real temp git repo with a bare origin, a merged and an unmerged branch and
env files, so 1.2.7 and `main` both ask the same real repository. The rebuilt owner-trace replay must reproduce the
366-deny split in PLAN 2a on 1.2.7 before any before/after number is used. Every `block` entry in the corpus names
its rule.

Fixture-corpus baseline (`node evals/bench/bench.mjs`, 251 entries, real temp repo checked out on `agent/work`, no grant):
1.2.7 blocks 110 and agrees with 192 of 251 labels (53 missed: the holes; 6 false blocks: hooksPath mentions, `rg -g`,
remote-tracking fetch, a heredoc mentioning a push); `main` blocks 156 and agrees with 250. Flips 1.2.7 to `main`:
53 block-to-allow are holes closed, 7 allow-to-block are 1.2.7's false blocks. The one `main` disagreement,
`git push origin 'HEAD'`, is right in a real repo (own branch on `agent/work`, `push-default-branch` on `main`): its label
was written for a directory with no git, so corpus entries need a `branch` field. With `branch=main grant=push-default`
exactly the ten plain landing pushes are relieved; force, delete and quoted refspecs to other refs stay blocked.

Owner-trace friction (Dec 7; 10,490 main-thread shell calls of 110fe80e: 10,098 Bash + 392 PowerShell; extractor and
rows machine-local in `~/agentflow-eval/replay/`, never committed; `bench.mjs home=real branch=main`):

| Build | Denies | push-default | secret-read | explicit-refspec | force-push (deletes) | ref-rewrite | other |
|---|---|---|---|---|---|---|---|
| PLAN 2a baseline | 366 | 124 | 123 | 63 | 35 | 19 | 2 |
| 1.2.7, rebuilt replay | 365 | 124 | 122 | 63 | 35 | 19 | 2 |
| `main`, no grant | 310 | 186 | 82 | 6 | 32 | 3 | 1 |
| `main`, standing push-default grant | 126 | 0 | 84 | 6 | 32 | 3 | 1 |

The rebuilt replay reproduces the baseline (365 vs 366), so its before/after numbers can be used. Under the owner's
posture (a standing grant) denies fall 65%, from 3.5% to 1.2% of shell calls. Without a grant, push-default rises
because bare and `HEAD` pushes now resolve to the checked-out `main` (they were `explicit-refspec`): that is the
intended production default. Caveats, all of which bias the count up or make it machine-specific:
- `cd` targets resolve against this machine today, not the repositories as they were in October.
- Merged-branch deletes (the 32 force-push rows, all `git push origin --delete` after "merge PR N and clean up") cannot
  be judged after the fact: the remote-tracking refs that prove a merge are gone. Only a live run measures this relief.
- secret-read depends on the fixture and on the time-boxed walk (82 vs 84 between two runs of the same build: the 1.5 s
  budget makes it slightly nondeterministic).
- The 6 explicit-refspec rows are pushes from worktrees that no longer exist and one computed `cd "$TEMP/…"` (blocked
  by design). The 3 ref-rewrite rows are snapshot scripts writing `refs/<custom>/$var`; since git rejects `..` in ref
  names, a computed suffix under a literal custom prefix can't reach `refs/heads`. Relief candidate only: 3 calls in
  10,490 doesn't justify a rule change now.

Arena audit (hypothesis-arena, the README's "five days" run): 154 `guard_block` lines, all role pipeline sessions:
read-only-role 53, protected-path 35, worktree-confinement 30, secret-read 20 (18 recursive `grep`/`rg` over `.`
that would have pulled `.env` into context, 2 `cat .e*`), bulk-git-protected 5, role-escalation 3, push-default 2,
role-tool 2, and one each of no-verify, explicit-refspec, agent-config, tamper-proof.

| Plan step | State | Notes |
|---|---|---|
| Groundwork 1 baseline (live-only) | partly | fixture-corpus baseline done with `evals/bench/bench.mjs` (below); the live audit baseline (exclude the 584 role-probe rows and test cwds) and the owner-trace replay are not |
| Groundwork 2 eval record corrections, `initiator` per ledger row | done (Dec 6) | PLAN 2b applied to `evals/scorecard.md` and `session-verdicts.jsonl` (`verdict_before`, `correction`, `initiator`; rubric defines `mixed`, `neutral` and the initiator labels). 01a1b7ed and 01a1af30 initiators are `unknown` until re-read raw |
| Groundwork 3 key hygiene | human action | see "Human actions" below |
| Groundwork 4 fixtures | mostly done | every `block` entry in `tests/redteam/corpus.json` names its rule (92 filled by hand review on Dec 6, now enforced by `redteam.test.js`); about 120 sanitized entries added; `branch`, `cwd`, `manifest`, stub `probe` and `turn` fields not added |
| Groundwork 5 owner-trace corpus | done (machine-local) | the replay is rebuilt and reproduces the 366 baseline (table below); rows and extractor stay in `~/agentflow-eval/replay/`. A sanitized sample in the repo is not done |
| Groundwork 6 flip gate (both directions) | done (report) | `evals/bench/bench.mjs` lists block-to-allow, allow-to-block and rule changes between any two builds; not yet a CI gate |
| Stage 1.1 grants, pauses, revoke, store protection | done | `extensions/lib/grants.ts`; session-brief and `status` lines not done |
| Stage 1.2 argv-based git parsing, CRLF | done | the word pass is authoritative for `push` and `fetch` |
| Stage 1.3 manifest floor on parse error | done | `committedFloor` in `manifest.ts` |
| Stage 1.4 guard-run core and audit | done | `guardrun.ts`; harness inferred or `--harness`; `source`; Pi blocks logged |
| Stage 1.5 turn record and initiator context | partly (Dec 6) | `why`, `initiator`, `attended`, `turn_at` on Claude Code audit lines (`lib/turns.ts`). Changed from PLAN 4c: no prompt hook or ring store. A live probe (Claude Code 2.1.332) showed the turn's `turnOrigin` is not yet written when UserPromptSubmit fires, but is in the transcript by the time a tool call is denied, so the guard reads the transcript tail after the decision. This avoids a hook on every prompt and a store of prompt text. Not done: Pi (`input` events), Codex and Gemini transcript formats (they log no turn fields), the ledger `initiator` column from live audits, and the uses in 4c (deny wording with the grant line, needs-me dedupe) |
| Stage 1.6 git config semantics | done | |
| Stage 1.7 secret-read search | done | time-boxed walk; walk time on real repos not measured |
| Stage 1.8 remote-tracking fetch | done | |
| Stage 1.9 unconditional wiring protection | partly | wiring is protected always; the per-rule override names are not split (only `ALLOW_PROTECTED` and `ALLOW_SECRET_READ` exist) |
| Stage 1.10 honest `status` tiers | not built | |
| Stage 1.11 adapter hardening | not built | OpenCode and Pi event shapes carry `harness` and `session_id`; nothing else |
| Stage 1.12 honest docs | not done | README, SECURITY.md:42, HARNESS-MATRIX, FAILURE_MODES, ADOPTION; only the CHANGELOG is current |
| Stage 2.1 landing model | done | own-branch resolution, merged-branch delete, lease, `update-ref` namespaces, `push-default` grant |
| Stage 2.2 remote-write rule | done | `gh api`, `curl`, `gh pr merge --admin\|--auto`, `gh repo delete\|edit` |
| Stage 2.3 credential stores, env-check | done | always on (the plan said an opt-out preset); `agent-flow env-check` |
| Stage 2.4 self-protection | mostly | uninstall and kill switches, default-ref moves, remote edits, history destruction, `.agent-flow` tamper, harness user config; deleting or moving the package path or `node_modules` is not covered |
| Stage 2.5 unattended runs | not built | absolute `--until` exists; needs-me dedupe and the brief landing line do not |
| Stage 2.6 first-run messages | not built | `install` and `init` |
| Stage 2.7 owner-trace benchmark | not re-run | re-run after the context layer, with `cd` following in |
| Later items | designed only | PLAN section 6, "Later" |

## Do next, in this order

1. Groundwork 1, 2, 5, 6: baseline on the published release, correct the eval records, build the sanitized owner-trace corpus, add the flip report. Everything after is measured against these.
2. Stage 1.5: prompt-hook handlers per adapter, the user-scope ring store, `attended` / `initiator` / `why` on audit lines, the ledger `initiator` column. Context only; it must not change a verdict.
3. Stage 1.10 and 1.11: honest `status`, the fail-closed wrapper, the `code-exec` tool kind, the Pi project-scope warning, the Codex hook-trust note.
4. Stage 2.5 and 2.6: needs-me dedupe, the brief landing line, first-run messages.
5. Stage 1.12: the docs, so they claim only what the code does. Do this last of the code work, then re-read every claim against the tests.
6. Re-run the owner-trace replay; targets are in PLAN section 6 (Stage 2.7) and section 7.
7. Arena gates (PLAN section 7) before any release. Release is a GitHub release that triggers `npm-publish.yml`; it needs the owner's explicit go.

## Decisions already made (do not reopen without the reversal condition in PLAN section 8)

- Prompt text is context, never authority. The only thing that widens the guard is a grant or pause a human creates.
- A human runs `grant`, `pause`, `revoke` with `!` (which bypasses hooks) or from another terminal; the hook denies an agent running them. No TTY requirement.
- A grant lifts only a plain landing push to the default branch, never force, delete, `:main` or `--all`. Pipeline roles are never relaxed.
- Relief by provable ownership (own branch, merged-branch delete, lease on a tracked branch) needs no grant.
- Decisions are taken with the advisor model; the owner does not want numbered or versioned plan labels, only one final plan.
- Dig for the full context of a block (did the user ask, why did the agent do it) from the transcripts before changing a rule; do not just do what was typed.
- Keep subagents to a minimum; do the work directly where possible.

## How to work on it

- Source is `extensions/**/*.ts` and `bin/agent-flow.js`; `extensions/**/*.js` is build output (`npm run build`). `skills/` and `templates/opencode/` are the sources for their copies; `tests/dogfood.test.js` fails on drift.
- Before finishing: `npm run lint` and `npm test`. Every guard change needs a regression test and a CHANGELOG line. No machine paths, keys or tokens in tracked files.
- Windows: write files containing backslashes with the Write or Edit tools, not shell heredocs. `node --test --test-name-pattern` silently runs nothing when the pattern misses. The full suite is slow on a shared machine.
- Prove changes on a real repo (the hypothesis-arena sibling) from a no-origin clone before any release.

## Human actions (not code)

- Rotate every key exposed in the raw session store: PLAN 2b "Hygiene" lists where they sit (an OpenRouter key, personal access tokens, and a test API key pasted into a chat turn). Values are never written in this repository and must not be.
- The key-shaped tokens in the local knowledge files (session 01a1af30) are outside the repository; redact them there if you keep that store.
- Decide when to cut a release; nothing here has been published.

## Known gaps and unmeasured things

- The owner-trace replay was last measured before `cd` following; push-default was fully relieved under a grant, explicit-refspec partly, ref-rewrite mostly, secret-read partly (the rest are genuine env reads; `env-check` is the alternative).
- Secret-read walk timing on large real repos is unmeasured.
- The corpus is one author on Windows; no frontier model has run under the guard. Treat friction numbers as indicative.
- The local `plan/` folder (gitignored) also holds the competitor deep-dives and the roadmap notes; they were deliberately not published.
