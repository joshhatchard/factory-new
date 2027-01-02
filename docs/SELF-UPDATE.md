# Factory self-update on macOS

Factory's automatic update setting is off by default. An enabled install checks at startup and every five minutes.

Existing personal installs use the commit stamped into their locally signed bundle and follow `joshhatchard/factory-new` main. Continue using that route for existing installs. The optional bootstrap below sets up a personal install.

Official downloads prepared for `mac-stable-v1` use published releases from the canonical repository. Factory checks that the candidate version is newer, the app is built for Apple silicon, and both bundles have the official Developer ID publisher, app ID, repository and release tag for their versions. Gatekeeper must also accept the candidate. The helper repeats these checks before replacement. Release checks and installation use the packaged app and macOS tools. GitHub CLI and the coding engine are used for project onboarding. See the [release runbook](MAC-RELEASE.md) for the approval and migration gates.

## Bootstrap once

- Use a Mac account that can write to `/Applications` and replace `/Applications/Factory.app`. macOS may separately require **System Settings → Privacy & Security → App Management** permission for the terminal doing the bootstrap and for Factory doing later swaps. A writable directory alone cannot establish this permission. On a managed Mac, ask your administrator if macOS denies the grant.
- Install Node.js 22.12 or later, npm, and `gh` in `/opt/homebrew/bin` or `/usr/local/bin`. Sign into GitHub with `gh auth login --hostname github.com`. The login needs read access to the canonical repository, Actions results, and source archives. The Mac needs network access to GitHub, npm, and Electron downloads.
- Keep the original signing certificate and private key available in the unlocked login keychain. By default the bootstrap uses the existing **Factory Local Signing** identity or creates it if needed. Set `FACTORY_SIGN_IDENTITY` for the bootstrap if you previously used a different identity. The signing key must allow `/usr/bin/codesign` to use it. Approve the keychain prompt during bootstrap if macOS presents one. The certificate must pass strict verification under the Mac’s local code-signing policy.
- Use a clean checkout at the canonical main tip after CI passes. Let active Factory jobs finish and quit Factory. Run `npm run install-app -- --self-update-bootstrap` from that checkout. The bootstrap verifies main and CI, signs and verifies the bundle before replacement, and keeps an existing bundle under `/Applications/.factory-bootstrap-*/Previous.app`. A move from an ad-hoc signature to a certificate may require granting Screen Recording again.
- Reopen Factory and enable **Settings → General → Automatically update Factory**. The status shows progress and failures. Turning the setting off cancels an attempt that has yet to hand off. After handoff, the helper finishes the transaction.

## Local build trust

Canonical main is a software distribution trust boundary. Protect it and review changes to the build scripts, lockfile, workflows, and updater as installation code. The updater reads only the canonical main ref, requires forward ancestry, and requires the exact revision's successful canonical `push` run of `.github/workflows/ci.yml` and its required `test` job on that run attempt. Missing, failed, or ambiguous evidence blocks installation. The updater fetches the exact revision archive and rechecks main and CI after staging and draining. Ticket fields, project settings, pull requests, and working copies cannot supply commands, refs, or destinations.

The GitHub CLI uses its existing login for metadata and archive retrieval. The build starts with a small environment, a temporary home, locked dependencies, fixed executable arguments, and suppressed subprocess output. GitHub credentials, npm credentials, and signing secrets are never passed to build subprocesses or written to update logs. Build scripts and dependencies execute as the user's account and may have that account's filesystem and network access. The temporary home and environment are hygiene controls, not a sandbox. Treat canonical source and lockfile changes accordingly.

The local updater uses the normal UI and Electron packaging steps, then stamps and signs the staged bundle with macOS `codesign`. It verifies the bundle ID, deep signature, and exact leaf certificate against the installed bundle.

## Installation and recovery

Both routes use a helper mode in the installed signed app. The helper matches its arguments against the parent's handoff marker and uses a private sibling staging directory. It runs as the current user and replaces `/Applications/Factory.app`. macOS can deny replacement through App Management or filesystem permissions.

Factory builds and stages an update while managed apps run, then swaps it in once they stop and no Factory work is in flight, or the next time Factory relaunches. Health names the apps it is waiting for. A newer revision replaces the staged one. Factory blocks new job admissions during handoff and lets in-flight work finish. It leaves the installed app open if the drain times out. Finish or dismiss an open feedback draft to let the update proceed. After the old app exits, the helper re-verifies the staged bundle, moves the old bundle aside and launches the candidate. Factory must acquire its single-instance lock, load its window, and render with real app state within 45 seconds. Background work starts only after the helper commits. A missing acknowledgment or install failure restores and relaunches the old bundle when macOS permits it. Factory blocks a failed revision or release version and checks again for a newer one. Settings, tickets, workspaces, and other Factory data stay in their usual locations.

Successful updates keep a rollback at `/Applications/.factory-update-*/Previous.app`. A helper crash, power loss, or permission denial during recovery can leave a handoff marker at `~/Library/Application Support/Factory/factory-update-pending.json`. While it exists, normal Factory launches are held. If the handoff has stopped, close any trial process, inspect the matching staging directory named in the marker, and restore `Previous.app` to `/Applications/Factory.app` if needed. Then remove just the stale handoff marker and open Factory. Keep the backup until Factory opens successfully. The latest result is in `factory-update-result.json` beside the marker.

## When an update fails

The message names the step, the error code, the cause and what to do. **Copy details** beside it copies the stack, syscall and path; the same text is in `~/Library/Logs/Factory/main.log`. Before showing an error, Factory clears its own stale handoff markers and leftover `.factory-update-*` and `factory-build-*` folders, and retries once where a retry can help. Folders holding a previous app bundle are kept.

A local install needs `Contents/Resources/factory-build-commit`. Builds from a clean checkout also seal the commit inside the app, so a bundle copied in without the stamp can still update.
