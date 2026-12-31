# Factory architecture

Factory has an Electron main process in `src/main/` and two React and TypeScript windows in `ui/`. The main window handles apps, tickets, and settings. A separate feedback window handles capture and submission. `src/preload.js` exposes the main-process calls to the windows. The [original project plan](PLAN.md) records the initial design.

## Running apps and filing feedback

`appManager.js`, `runner.js`, and `git.js` start and stop each app's run command, collect its output, and watch the configured branch. Factory fast-forwards a clean checkout on that branch and restarts the running app when new commits arrive. It installs dependencies when the package manifest or lockfile changes.

`feedback.js` and `capture.js` handle the global shortcut and screenshot selection. `ticketService.js` and `github.js` file the issue through the authenticated GitHub CLI. Screenshots are stored on the target repository's `factory-screenshots` branch and linked from the issue. Their visibility follows the repository's access. Factory adds no dependencies or instrumentation to the managed app.

## Tickets and engine workspaces

Issues carry labels such as `factory:draft`, `factory:approved`, `factory:working`, `factory:pr-open`, and `factory:needs-help`. Another tool can use those labels to work the same queue. A ticket can override the app's engine with an `engine:<id>` label.

`engines.js` provides adapters for Claude Code, Codex, Gemini CLI, Aider, and custom commands. Aider handles fixes only. A custom command gets the prompt on standard input and the variables `FACTORY_MODE`, `FACTORY_PROMPT_FILE`, `FACTORY_SCREENSHOT`, `FACTORY_OUTPUT_FILE`, `FACTORY_ISSUE`, and `FACTORY_REPO`. Engines run under their own CLI logins.

`fixer.js` works in an isolated ticket workspace on a `factory/issue-<number>` branch. It runs the project's checks and opens a PR that links the issue. Auto-merge is gated by checks and review for the exact PR commit. High-risk changes require human approval. Tickets that need help stay visible in the **Tickets** tab, where you can retry or review them.

`brief.js` maintains a bounded structural map and verified lessons from merged changes. Large tickets can get a read-only planning pass before implementation. Factory tracks usage and outcomes per ticket, and the ticket view shows progress against the configured limits.

## Updating Factory

The optional updater is separate from the app runner. It follows the canonical Factory repository and stages a locally signed build. See [local self-update](SELF-UPDATE.md) for its trust checks, bootstrap, and recovery.
