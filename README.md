# Factory

Factory is a macOS menu-bar app for developers and small teams who test their own apps and track work in GitHub. It runs a local checkout, turns on-screen feedback into GitHub issues, and uses a coding CLI on your Mac to work on approved tickets and open pull requests.

**A signed public download is unavailable.** Build and install Factory from source.

## Requirements

- A Mac running macOS 12 Monterey or later, the minimum for the bundled Electron version. The installer needs permission to write to `/Applications`.
- Git and [Node.js](https://nodejs.org/) with npm to build Factory. `npm run install-app` requires Node.js 22.12 or later for Electron packaging. The UI build also supports Node.js 20.19 or later in the 20.x series.
- A GitHub account with permission to file issues and push branches to the repository you register. A coding CLI such as Codex or Claude Code must be installed and signed in to draft and fix tickets.

## Quickstart

Clone, build, and install Factory.

```sh
git clone https://github.com/joshhatchard/factory-new.git
cd factory-new
npm run install-app
```

The installer builds, locally signs, and opens `/Applications/Factory.app`. Look for the Factory asterisk in the menu bar or open Factory from Applications. The installer replaces an existing Factory installation.

1. **Connect your tools.** The setup screen checks Git, [GitHub CLI](https://cli.github.com/manual/gh_auth_login), and [Claude Code](https://code.claude.com/docs/en/cli-reference) or [Codex](https://developers.openai.com/codex/cli/reference). Run the sign-in commands in Terminal and follow the providers’ prompts. Click **Check again** when you return. Each provider manages its own credentials.
2. **Register an app.** Click **Add project** and choose an existing checkout of a GitHub project where you have write access and Issues are enabled. Confirm the repository and branch. Install the project’s runtime separately, set its run command, such as `npm run dev`, then click **Start** on the **App** tab.
3. **File feedback.** Press **Control+Option+F** and enter a small change, such as “Add a label to the search field.” When you first attach a screenshot, Factory explains the Screen Recording access macOS may request. You can continue with text feedback. Confirm the selected app, review any attached image, and press **Command+Return** to file the GitHub issue.
4. **Follow the fix.** Open the **Tickets** tab and approve the draft. Follow the engine's progress there and open the resulting pull request on GitHub. With automatic pulling enabled, Factory pulls the merged change and restarts the app when its checkout is clean and on the tracked branch.

**Auto-approve** starts off and **Auto-merge** starts on. Turn off **Auto-merge** in **Settings → Automation** if you want to review and merge the pull request yourself.

## Build a fork

Set `factoryProduct.appId` in `package.json` to your reverse-DNS application ID, such as `org.example.factory`. Set `factoryProduct.selfRepo` to your GitHub `owner/repo` slug. Factory uses that repository for the sidebar's Factory group and for post-merge notices.

Run `npm run dist` to package the fork. If you use `npm run install-app`, it replaces `/Applications/Factory.app`. The signed updater is reserved for the official build. Rebuild the fork to update it.

## More information

- [Architecture](docs/ARCHITECTURE.md) explains app management, feedback, engine workspaces, and review.
- [Local self-update](docs/SELF-UPDATE.md) covers the optional signed bootstrap and rollback. For a manual update, run `git pull --ff-only` and `npm run install-app` from your Factory checkout.
- [Troubleshooting](docs/TROUBLESHOOTING.md) covers launch, screen capture, GitHub access, and tickets.
- [Contributing](CONTRIBUTING.md) covers development and local checks. See the [security policy](SECURITY.md) for vulnerability reporting.

## License

Factory's first-party code is available under the [MIT License](LICENSE). Third-party materials remain subject to their own licenses and notices. Factory's artwork, icons, and branding are outside this MIT grant.

Redistribution clearance is pending for the tray assets `assets/tray.svg`, `assets/trayTemplate.png`, and `assets/trayTemplate@2x.png`, the app icon files `build/icon.svg` and `build/icon.png`, and the logo artwork embedded in `ui/components/logo.tsx`. Obtain clearance before redistributing this artwork, including in builds that contain it.
