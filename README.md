# Factory

Factory is a macOS menu-bar app for developers and small teams who test their own apps and track work in GitHub. It runs a local checkout, turns on-screen feedback into GitHub issues, and uses a coding CLI on your Mac to work on approved tickets and open pull requests.

**A signed public download is unavailable.** The [macOS release runbook](docs/MAC-RELEASE.md) covers the internal Apple silicon download rehearsal and the approvals required before a public release. Install from source today.

## Requirements

- A Mac running macOS 12 Monterey or later, with permission to install apps in `/Applications`. The download rehearsal targets Apple silicon.
- Git, GitHub CLI, and a GitHub sign-in with permission to file issues and push branches to the repository you register.
- A supported coding engine (Codex or Claude Code), installed and signed in, and the runtime and tools your target project needs.
- For the source install below, use [Node.js](https://nodejs.org/) 22.12 or later with npm. The packaged download used in the rehearsal opens without building or signing Factory on the receiving Mac.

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
- [Self-update](docs/SELF-UPDATE.md) covers personal installs, the release channel, and rollback. For a manual source update, run `git pull --ff-only` and `npm run install-app` from your Factory checkout.
- [Troubleshooting](docs/TROUBLESHOOTING.md) covers launch, screen capture, GitHub access, and tickets.
- [Contributing](CONTRIBUTING.md) covers development and local checks. See the [security policy](SECURITY.md) for vulnerability reporting.

## License

Factory's first-party code is available under the [MIT License](LICENSE). Third-party materials remain subject to their own licenses and notices. Factory's artwork, icons, and branding are outside this MIT grant.

Redistribution clearance is pending for the tray assets `assets/tray.svg`, `assets/trayTemplate.png`, and `assets/trayTemplate@2x.png`, the app icon files `build/icon.svg` and `build/icon.png`, and the logo artwork embedded in `ui/components/logo.tsx`. Obtain clearance before redistributing this artwork, including in builds that contain it.
