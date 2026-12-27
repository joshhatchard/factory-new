# Factory

## Disposable local Codex trial

The repeatable offline integration simulation is included in `npm test`; it uses a fake local `codex` executable, a temporary bare Git origin, and an in-memory ticket/PR transport. It does not use GitHub or a model.

To deliberately run the installed real Codex CLI against the same tiny, disposable fixture, use:

```sh
npm run trial:local -- --live-codex
```

The flag is mandatory. The trial creates a preserved `mkdtemp` workspace under `TMPDIR`, uses only a local bare origin, leaves `main` unchanged, keeps auto-approve and auto-merge off, and prints an evidence summary. It cannot prove behavior of a model beyond that one isolated run; review the resulting local branch before relying on it.

A small macOS menu-bar app that:

1. **Runs the app you're testing** and restarts it whenever `main` gets new commits (pull, `npm install` only if needed, restart).
2. **Turns on-screen feedback into GitHub Issues.** Press a shortcut, drag over anything on screen, type a comment.
3. **Has a coding engine fix the tickets** on your Mac (Claude Code, Codex, Gemini CLI, Aider, or any command you add), runs the repo's checks, and opens a PR.

Two switches control how hands-off it is: **Auto-approve tickets** and **Auto-merge fixes**. Both are off to start.

Nothing is added to the apps you ship. The design is in [docs/PLAN.md](docs/PLAN.md).

## Set up on your Mac

You need Node (you already have it), the GitHub CLI and at least one engine (Claude Code or Codex).

```bash
# 1. GitHub CLI (skip if `gh --version` already works)
brew install gh

# 2. Sign the GitHub CLI in, and let git use that login for pushes
gh auth login
gh auth setup-git

# 3. Get the factory and install it as a Mac app
git clone https://github.com/joshhatchard/factory-new.git ~/Desktop/factory
cd ~/Desktop/factory
npm run install-app
```

`npm run install-app` builds **Factory.app**, puts it in Applications and opens it. A diamond appears in the menu bar. There's no Dock icon, and it keeps running after you close Terminal.

- **Open at login:** tick it in the menu-bar menu (or Settings) so Factory starts whenever you log in.
- **Updating Factory itself:** `cd ~/Desktop/factory && git pull && npm run install-app`.
- **If macOS says it can't open Factory:** right-click Factory in Applications and choose **Open**, or run `xattr -cr /Applications/Factory.app`. The install script already does this, so you shouldn't need it.
- **Can't see the diamond?** On a MacBook the notch can hide menu-bar icons when there are many. Everything in the menu is also in the Factory window (top right: Auto-approve, Auto-merge, Give feedback, Quit), and the window opens whenever you open Factory from Applications or Spotlight. You can also turn on **Show in Dock** in Settings.
- **Something wrong?** The log is at `~/Library/Logs/Factory/main.log` (`open ~/Library/Logs/Factory`). To see it live, run `/Applications/Factory.app/Contents/MacOS/Factory` in Terminal.
- **Running from source instead:** `npm start` still works for development, but closing Terminal stops it.

### Register Variant

1. In the Factory window, click **+ Add app** and choose `~/Desktop/design-varients-canvas`.
2. It fills in the GitHub repo from the folder and guesses `npm run dev`. Change the run command if needed (Honix uses `npm run local`).
3. Click **Start**. From now on, when a PR merges into `main`, the factory pulls it and restarts Variant within a minute. If you have uncommitted changes in that folder, it leaves it alone and says so.

The app you had running starts again by itself next time you open the factory.

### Give feedback

- Press **Control+Option+F** (⌃⌥F) anywhere (or choose **Give feedback…** from the menu bar).
- Drag over the part of the screen you mean (or press Space and click a window). Esc cancels.
- Type what should change and press **Cmd+Return**.

The first time, macOS asks to allow screen recording. Turn it on for **Factory** in System Settings > Privacy & Security > Screen & System Audio Recording, then restart Factory (the feedback window and Settings have a **Restart Factory** button). Until then, feedback still works without a screenshot, and Factory won't keep bringing the prompt back. Settings shows whether screenshots are allowed.

`npm run install-app` signs Factory with a certificate it makes once on your Mac, called "Factory Local Signing" (in your login keychain, used only to sign apps you build). That keeps the app's identity the same across updates, so macOS keeps the permission. The first install with it needs the permission granted one more time: remove Factory from the list with **−**, then give feedback once, allow it, and restart Factory. If macOS shows the setting as on but Factory still says it can't take screenshots, click **It's on, try anyway**.

The factory files the issue on that app's repo right away, then has your engine read the code and write it up properly (problem, expected result, where to look, acceptance criteria). If that shortcut clashes with another app, click the shortcut box in Settings and press the keys you want instead.

### The switches

Both are in the menu bar and on the Settings tab.

| | On | Off |
| --- | --- | --- |
| **Auto-approve tickets** | Your comment becomes an approved ticket and an engine starts on it. | The ticket waits on the Tickets tab for you to edit and approve. |
| **Auto-merge fixes** (on by default) | The PR merges once local checks and any GitHub checks pass, and your app restarts on it. | The PR waits for you on GitHub. Merging it yourself still restarts the app. |

**Pause fixing** stops engines picking up new tickets without stopping filing.

### Engines

Pick the default engine on the Settings tab, override it per app, or per ticket on the Tickets tab (this adds an `engine:<id>` label).

- **Claude Code** (`claude`): drafts tickets with read-only tools; fixes with `--permission-mode acceptEdits` and only file tools plus `npm`, `npx`, `node` and read-only git.
- **Codex** (`codex exec`): drafts in a read-only sandbox; fixes in its workspace-write sandbox. Its configured reasoning effort is passed through without changing an explicit engine choice.
- **Gemini CLI** (`gemini`): fixes with `--yolo`.
- **Aider** (`aider`): fixes only; tickets are written by another engine.
- **Custom**: any command. It gets the prompt on stdin and these variables: `FACTORY_MODE` (`draft` or `fix`), `FACTORY_PROMPT_FILE`, `FACTORY_SCREENSHOT`, `FACTORY_OUTPUT_FILE`, `FACTORY_ISSUE`, `FACTORY_REPO`.

Each engine runs with your own login and plan. The factory never sees or stores your credentials; it just starts the CLI, the same as typing it in Terminal.

Engines work in their own copy of the repo (in the factory's data folder), never in your app folder. For each ticket: new branch `factory/issue-<n>`, run the engine, then run the same checks the repo's GitHub Actions run (read from `.github/workflows`, skipping jobs marked `continue-on-error`; otherwise `npm test` / `npm run lint` / `npm run typecheck`). It runs `npm run format` first when CI checks formatting, and installs Playwright's browser once when there are e2e tests. One retry if checks fail, then push and open a PR with a short title and summary that says `Fixes #<n>`. If something goes wrong the ticket gets a `factory:needs-help` label and a comment saying why; **Try again** on the Tickets tab re-queues it.

### Speed

- **Project brain:** Factory keeps a bounded, revision-keyed structural map, conventions and verified reusable lessons. After a confirmed merge it resolves the actual merge SHA in Factory’s own clone (fetching only that SHA from its configured `origin` when absent), reads the verified Git tree rather than an engine worktree, and prunes deletions. It excludes sensitive-looking paths, symlinks and binary files, stores no source snippets, and sends only map entries selected for explicit ticket paths. If that tree is unavailable (for example offline or shallow history), the merge is still recorded and map refresh is deferred.
- **Planner:** a large or complex ticket gets at most one tracked, budgeted, read-only planning turn using its resolved engine (Claude uses the planner model; Codex uses high reasoning; unsupported engines skip planning). Factory validates ordered dependencies, non-overlapping file ownership and acceptance criteria, invalidates cached plans when the issue or base SHA changes, and runs every validated scope sequentially in the ticket workspace with isolated worker sessions and restart checkpoints. If the remaining budget cannot support separate workers, it sends the whole validated plan in one bounded worker prompt. Small intake skips code reading; normal Claude work defaults to Sonnet and fast work defaults to Haiku. Large tickets that already split cleanly at intake still become 2 to 4 smaller tickets (the original is labelled `factory:split`).
- **Adaptive routing and evidence:** every paid engine call is recorded locally by repo/issue/stage with observed CLI token/cache usage, actual model, session id and duration. Outcomes are observations, not paid calls. Only explicit repair turns count as retries: multiple successful planned workers plus a merge are zero retries, while a failed worker followed by a successful repair counts once. After at least six completed tickets in the same repository, engine and task class, retry-free cohorts may lower effort and troubled cohorts may raise it. High effort selects the configured complex model (or planner model fallback) for Claude and high reasoning for Codex; an explicit engine selection is never replaced. Prompts, screenshots, credentials and raw output are not recorded. Unknown CLI usage stays “unknown”, never zero. The Tickets view shows paid-call, retry and merged-outcome accounting.
- **Parallel:** up to 2 tickets are worked on at once by default (Settings > Speed), each in an isolated per-ticket workspace. Explicit file paths in tickets allow independent work; unknown or overlapping scope waits conservatively. Interrupted workspaces and session identifiers are retained for a narrow resume.
- **Budgets and limits:** the default per-ticket output budget is 20k tokens with five attempts per ticket, shared across intake, planning, fixes, retries and reviews. A CLI rate-limit response pauses that ticket for five minutes. Subscription availability is not guessed; Factory does not switch engines unless you opt in.
- **Review gate:** meaningful code changes require a review for the current PR head before auto-merge; security/auth/payment/workflow paths additionally require human approval. Pending, failed, absent or stale checks never auto-merge.
- **No needless installs:** `npm install` only runs when `package.json` or the lockfile changed.
- **Fast local checks:** builds and screen (e2e) tests are left to GitHub by default. If they fail there, Factory has the engine fix it once. Turn on "Run slow checks" in Settings > Speed to run everything locally first.

### Tickets any tool can pick up

Tickets are ordinary GitHub Issues. The state is in labels, so a cloud agent or another tool can work the same queue:

- `factory:draft`: waiting for approval
- `factory:approved`: ready for any engine
- `factory:working`: claimed (set this when you start)
- `factory:pr-open`: a PR is open (put `Fixes #<n>` in it)
- `factory:needs-help`: needs a person

Screenshots are stored on a `factory-screenshots` branch of the same repo (never merged), so they show in the issue for anyone with access to the private repo.

## Daily use

1. **Start your app** from the menu bar (click the diamond, then the app, then **Start**). Leave it running. When a fix merges into `main`, Factory pulls it and restarts the app, so you never run `npm run dev` again.
2. **Use the app as normal.** When something's off, press **⌃⌥F**, drag over it, write what should change, press **Cmd+Return**.
3. **Approve tickets** (when Auto-approve is off): open Factory > **Tickets**. Each ticket shows its state. Click **Edit** to tweak the write-up, **Approve** to queue it, or change the engine in the dropdown. **Tidy** (or **Tidy all**) rewrites a ticket's title and description from your original words, and renames its PR to match.
4. **Let it work.** The engine picks up approved tickets one at a time. The Tickets tab shows what it's doing; click **Engine log** to watch.
5. **Merge** (when Auto-merge is off): you get a notification when a PR is ready. Review and merge it on GitHub, and your app restarts on it.
6. **When something needs you**, the ticket says **Needs help** and shows why right on the Tickets tab, with what you can do (usually edit the ticket and click **Try again**). If GitHub's checks fail on a fix, Factory first asks the engine to fix them once by itself.

Going out? Turn on **Auto-approve tickets** and **Auto-merge fixes** in the menu bar and leave your Mac on. Want more control? Turn them off, and everything waits for you.

## Development

```bash
npm test        # unit tests (node --test)
npm run check   # syntax check
```

Code is plain JavaScript with no bundler. `src/main/` is the Electron main process (`runner.js`, `git.js`, `appManager.js` for running apps; `github.js`, `ticketService.js`, `engines.js` for tickets; `fixer.js` for the fix loop). `src/renderer/` is the window UI.

To exercise the efficiency behavior without external services, run `node --test test/efficiency.test.js`. Those fixtures cover JSON/JSONL usage accounting, planner validation, conservative adaptive routing, scoped revision-cached project context, and stale/high-risk review gates. The normal suite uses local fake Git/GitHub/CLI fixtures; it does not call a live model or GitHub. Review diffs are never persisted; binary or truncated diffs and high-risk paths require manual review. Strictly documentation-only diffs can skip the paid review only when matching checks pass and diff review is enabled; disabling that setting leaves merges manual rather than bypassing the gate.
