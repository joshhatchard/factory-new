# Factory

Factory is a macOS menu-bar app for developers and small teams who test their own apps and track work in GitHub. It runs a local checkout, turns on-screen feedback into GitHub issues, and uses a coding CLI on your Mac to work on approved tickets and open pull requests.

**A signed public download is unavailable.** Build and install Factory from source.

## Requirements

- A Mac running macOS 12 Monterey or later, the minimum for the bundled Electron version. The installer needs permission to write to `/Applications`.
- Git, [Node.js](https://nodejs.org/) with npm, and the [GitHub CLI](https://cli.github.com/). `npm run install-app` requires Node.js 22.12 or later for Electron packaging. The UI build also supports Node.js 20.19 or later in the 20.x series.
- A GitHub account with permission to file issues and push branches to the repository you register. A coding CLI such as Codex or Claude Code must be installed and signed in to draft and fix tickets.

## Quickstart

Install the GitHub CLI using the instructions for your system. If you already use Homebrew, run `brew install gh`. Then run:

```sh
gh auth login
gh auth setup-git
git clone https://github.com/joshhatchard/factory-new.git
cd factory-new
npm run install-app
```

The installer builds, locally signs, and opens `/Applications/Factory.app`. Look for the Factory asterisk in the menu bar or open Factory from Applications. The installer replaces an existing Factory installation.

1. **Register an app.** Click **Add app** and choose an existing checkout of a GitHub project you control, such as a folder named `example-web-app`. Confirm the repository and branch. Set the project's run command, such as `npm run dev`, then click **Start** on the **App** tab.
2. **Select your engine.** In **Settings → Engines → Default engine**, choose the coding CLI you installed and signed in to, such as **Codex** or **Claude Code**.
3. **File feedback.** Press **Control+Option+F**, select a region, and enter a small change, such as “Add a label to the search field.” Confirm the selected app and press **Command+Return**. Factory files a GitHub issue. macOS may ask for Screen Recording permission when you capture an image. Review the image before submitting, especially if the repository is public.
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
