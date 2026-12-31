# Factory plan

Historical design notes for the original macOS menu-bar app. See the [architecture guide](ARCHITECTURE.md) for the current implementation.

## 1. Keep the app running on the latest code

- Register a local app checkout, such as `example-web-app`, and its run command, such as `npm run dev`.
- The factory runs that command and keeps its logs.
- Every 60 seconds it runs `git fetch` and compares the folder with `origin/main`.
- When main has new commits and the folder is clean and on `main`, it pulls (fast-forward only), runs `npm install` only if `package.json` or `package-lock.json` changed, and restarts the app.
- If the folder has local changes or is on another branch, it leaves it alone and says why.

## 2. Feedback without touching the shipped app

- A global shortcut (default `Control+Option+F`) opens the macOS drag-to-select screenshot tool.
- A small window shows the screenshot, an app picker and a comment box.
- On submit the factory files a GitHub Issue on that app's repo, labelled `factory`.
- Screenshots for private repos: committed to a `factory-screenshots` branch in the same repo (never merged) and linked from the issue, so anyone with repo access sees them. A local copy is kept for the engines.
- Nothing is added to the apps themselves.

## 3. Fix tickets with any engine

- An engine is a command-line coding agent on the Mac, run with the developer's own login: Claude Code and Codex built in, plus Gemini CLI, Aider, or any custom command. The factory never reads or stores credentials; it just runs the CLI.
- Default engine per app; a ticket can override it with an `engine:<id>` label.
- Each app gets its own working clone inside the factory's data folder, so the developer's checkout stays on `main`.
- For an approved ticket: branch `factory/issue-<n>`, run the engine, run the repo's checks (`test`, `lint`, `typecheck` scripts when present), give the engine one retry if checks fail, then push and open a PR that says `Fixes #<n>`.

## Two switches

- **Auto-approve tickets.** On: a comment becomes an approved ticket and work starts. Off: the engine writes a proper ticket from the comment and it waits as a draft for you to edit and approve.
- **Auto-merge fixes.** On: the PR merges once local checks and any GitHub checks pass, and the runner restarts the app. Off: the PR waits for the developer.

## Ticket labels (engine-neutral)

Tickets are plain GitHub Issues. Any tool, including a cloud agent, can work them by following the labels:

| Label | Meaning |
| --- | --- |
| `factory` | Filed through the factory |
| `factory:draft` | Waiting for you to edit and approve |
| `factory:approved` | Ready for any engine to pick up |
| `factory:working` | An engine has claimed it |
| `factory:pr-open` | A PR is open for it |
| `factory:needs-help` | The engine or checks failed; needs a person |
| `engine:<id>` | Optional: which engine should take it |

## Auth

GitHub access uses the GitHub CLI (`gh`) login on the Mac. No token store of our own.

## Tech

The initial design used an Electron main process and plain JavaScript. Logic lives in small modules tested with `node --test`. CI runs the tests on every PR.

## Build order

1. App runner, watcher, config, tray and main window.
2. Feedback capture, screenshot upload, issues list, ticket drafting.
3. Engine adapters, fixer loop, auto-merge, the two switches.
4. Setup guide.
