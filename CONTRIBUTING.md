# Contributing to Factory

For ordinary bugs and feature ideas, check the [open issues](https://github.com/joshhatchard/factory-new/issues) before filing a report. Follow the [security policy](SECURITY.md) for vulnerabilities. Remove credentials, private project details, and personal information from public logs and images before sharing them.

## Develop locally

Follow the [requirements](README.md#requirements) and clone instructions in the README. From the checkout:

```sh
npm ci
npm start
```

`npm start` builds the UI and launches the development app. For UI work, use `npm run ui:dev` to open the windows in a browser with fixture data. Visit `/feedback.html` for the feedback window.

## Check your change

On a fresh macOS checkout, Node.js, npm, and Git are enough to run `npm run check` and `npm test`. Run `npm ci` before `npm run ui:build` to make the locked build tools available.

```sh
npm run check
npm test
npm run ui:build
```

The test suite uses local fixtures for Git, GitHub, and coding engines. To exercise the installed Codex CLI against a disposable local fixture, run `npm run trial:local -- --live-codex`. That optional trial makes a real engine call and writes its results to a temporary workspace.

Keep pull requests focused. Link the issue, explain the behavior change, and record what you tested. Use a real, approved screenshot only when it helps reviewers understand the change and is safe to publish.
