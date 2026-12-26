# Factory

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

# 3. Get the factory and start it
git clone https://github.com/joshhatchard/factory-new.git ~/Desktop/factory
cd ~/Desktop/factory
npm install
npm start
```

A ◇ appears in the menu bar (◆ when an app is running). The Factory window opens the first time.

### Register Variant

1. In the Factory window, click **+ Add app** and choose `~/Desktop/design-varients-canvas`.
2. It fills in the GitHub repo from the folder and guesses `npm run dev`. Change the run command if needed (Honix uses `npm run local`).
3. Click **Start**. From now on, when a PR merges into `main`, the factory pulls it and restarts Variant within a minute. If you have uncommitted changes in that folder, it leaves it alone and says so.

The app you had running starts again by itself next time you open the factory.

### Give feedback

- Press **Cmd+Shift+.** anywhere (or choose **Give feedback…** from the menu bar).
- Drag over the part of the screen you mean (or press Space and click a window). Esc cancels.
- Type what should change and press **Cmd+Return**.

The first time, macOS asks to allow screen recording. Allow it for **Terminal** (the app you ran `npm start` from) in System Settings > Privacy & Security > Screen & System Audio Recording, then quit and restart the factory.

The factory files the issue on that app's repo right away, then has your engine read the code and write it up properly (problem, expected result, where to look, acceptance criteria). You can change the shortcut in Settings.

### The switches

Both are in the menu bar and on the Settings tab.

| | On | Off |
| --- | --- | --- |
| **Auto-approve tickets** | Your comment becomes an approved ticket and an engine starts on it. | The ticket waits on the Tickets tab for you to edit and approve. |
| **Auto-merge fixes** | The PR merges once local checks and any GitHub checks pass, and your app restarts on it. | The PR waits for you on GitHub. Merging it yourself still restarts the app. |

**Pause fixing** stops engines picking up new tickets without stopping filing.

### Engines

Pick the default engine on the Settings tab, override it per app, or per ticket on the Tickets tab (this adds an `engine:<id>` label).

- **Claude Code** (`claude`): drafts tickets with read-only tools; fixes with `--permission-mode acceptEdits` and only file tools plus `npm`, `npx`, `node` and read-only git.
- **Codex** (`codex exec`): drafts in a read-only sandbox; fixes with `--full-auto`.
- **Gemini CLI** (`gemini`): fixes with `--yolo`.
- **Aider** (`aider`): fixes only; tickets are written by another engine.
- **Custom**: any command. It gets the prompt on stdin and these variables: `FACTORY_MODE` (`draft` or `fix`), `FACTORY_PROMPT_FILE`, `FACTORY_SCREENSHOT`, `FACTORY_OUTPUT_FILE`, `FACTORY_ISSUE`, `FACTORY_REPO`.

Each engine runs with your own login and plan. The factory never sees or stores your credentials; it just starts the CLI, the same as typing it in Terminal.

Engines work in their own copy of the repo (in the factory's data folder), never in your app folder. For each ticket: new branch `factory/issue-<n>`, run the engine, run `npm test` / `npm run lint` / `npm run typecheck` if the repo has them, one retry if they fail, then push and open a PR that says `Fixes #<n>`. If something goes wrong the ticket gets a `factory:needs-help` label and a comment saying why; **Try again** on the Tickets tab re-queues it.

### Tickets any tool can pick up

Tickets are ordinary GitHub Issues. The state is in labels, so a cloud agent or another tool can work the same queue:

- `factory:draft`: waiting for approval
- `factory:approved`: ready for any engine
- `factory:working`: claimed (set this when you start)
- `factory:pr-open`: a PR is open (put `Fixes #<n>` in it)
- `factory:needs-help`: needs a person

Screenshots are stored on a `factory-screenshots` branch of the same repo (never merged), so they show in the issue for anyone with access to the private repo.

## Development

```bash
npm test        # unit tests (node --test)
npm run check   # syntax check
```

Code is plain JavaScript with no bundler. `src/main/` is the Electron main process (`runner.js`, `git.js`, `appManager.js` for running apps; `github.js`, `ticketService.js`, `engines.js` for tickets; `fixer.js` for the fix loop). `src/renderer/` is the window UI.
