# Install and set up Agent Flow

One page: pick a way in, install, set up the repository, run a task, and know what to do when the guard blocks you.
Needs Node 20+ and git. Nothing is added to your project's dependencies.

## 1. Pick how you want it

| You want | Command | What you get |
|---|---|---|
| **The full thing** (recommended) | `npx @drix10/agent-flow install --harness claude` | The skills, the guard hook that blocks risky tool calls, the Reviewer agent, and (in a repo with no `package.json`) a small vendored runtime in `.agent-flow-runtime/` |
| Only the skills, any agent | `npx skills add Drix10/agent-flow` | The six `agent-flow-*` skills copied into your agents' skill folders. **No guard, no hook, no runtime.** The skills call the CLI through `npx`, so they work, but nothing stops an agent touching a protected file |
| Skills as a Claude Code plugin | `/plugin marketplace add Drix10/agent-flow`, then `/plugin install agent-flow@agent-flow-marketplace` | The skills only. Run `install` as well to get the guard |
| Look first, change nothing | `npx @drix10/agent-flow scan` | A read-only report: languages, test and lint commands, CI, secret suspects |
| The short `agent-flow` command | `npm install --global @drix10/agent-flow` | The same CLI everywhere; use `agent-flow install --harness claude` |
| Pi | `pi install npm:@drix10/agent-flow` | The package, with the guard as a Pi extension |

So `npx skills add` is the easy command for the skills, not a replacement for `install`: use `install` when you want protection.

Replace `claude` with `codex`, `gemini`, `cursor`, `copilot`, `windsurf`, `opencode`, `cline`, `kiro`, `qoder`, `swival`, `factory`, `commandcode` or `agents` for those tools.
What each tool actually enforces is in [docs/HARNESS-MATRIX.md](docs/HARNESS-MATRIX.md): the guard blocks tool calls directly on Claude Code and Pi; elsewhere the skills guide the agent and the pre-commit hook and CI catch the slips.

## 2. Install

```bash
cd your-repo
npx @drix10/agent-flow install --harness claude      # add --dry-run first to see what it would write
```

Commit what it created (skills folder, hook wiring and, if present, `.agent-flow-runtime/`) so other clones get the same protection.

## 3. Tell it what must never be touched

Ask your agent: *"use the agent-flow-bootstrap skill"* (Claude Code: `/agent-flow-bootstrap`).
It scans the repository read-only and proposes `AGENTS.md` and `CONTEXT_MANIFEST.json`, then asks about protected paths, risk boundaries and the commands that build, test and lint. It writes each file only after you approve.

Prefer to hand the whole setup to an agent? Give it the prompt in [SETUP.md](SETUP.md).

Then wire and check:

```bash
npx @drix10/agent-flow hook install      # pre-commit gate
npx @drix10/agent-flow codeowners --yes  # owner review on protected paths
npx @drix10/agent-flow doctor            # context files vs what is on disk
npx @drix10/agent-flow gates run         # your build/test/lint commands really pass
npx @drix10/agent-flow status            # one screen: what protects this repo
```

In a repo with a vendored runtime use `node .agent-flow-runtime/bin/agent-flow.js` instead of `npx @drix10/agent-flow`.

## 4. Run a task

```bash
npx @drix10/agent-flow run "Add a --json flag so CI can parse the output" --dry-run   # setup gaps only
npx @drix10/agent-flow run "Add a --json flag so CI can parse the output"             # real run, local worktree
npx @drix10/agent-flow run <issue-number> --pr                                        # push and open a draft PR
```

It works in its own git worktree: one agent implements, a second reviews, a third runs the gates. You come back to checked work. First-run walkthrough: [docs/QUICKSTART.md](docs/QUICKSTART.md).

## 5. When the guard blocks something you wanted

Agents may not push to the default branch, read secret files or touch protected paths on their own. You can widen that, for a limited time, from your own terminal (or with `!` inside the agent session, which never goes through the hook). An agent that tries to run these is refused:

```bash
agent-flow grant push-default --days 7 --reason "release week"   # let agents push to the default branch (force, delete and --all stay blocked)
agent-flow pause --rule secret-read --hours 2                     # switch one rule off for a while (--all for the kill switch)
agent-flow grants                                                 # what is granted or paused right now
agent-flow revoke --all                                           # end them early
agent-flow env-check OPENAI_API_KEY                               # is it set? how long? never the value
```

Pushing your own feature branch, deleting a branch that is already merged and merging your own pull request need no grant.

## 6. Keep it current, or remove it

```bash
npx @drix10/agent-flow@latest update --yes      # refreshes unedited skills, hooks and the vendored runtime; your edits are kept
npx @drix10/agent-flow uninstall --yes          # removes what install wrote and nothing else (--keep-runtime, --keep-hook)
```

## Troubleshooting

- **`status` says no guard hook:** run `install --harness <your tool>` again; `doctor` names the exact problem.
- **A block you think is wrong:** the message names the rule. Pause that rule as above, then open an issue with the command and the rule name.
- **Windows:** use Git Bash or PowerShell; the guard handles both. Gates that only work on one OS can be marked as such in the manifest.
- **More:** [docs/ADOPTION.md](docs/ADOPTION.md) (adopting in layers), [FAILURE_MODES.md](FAILURE_MODES.md), [SECURITY.md](SECURITY.md).
