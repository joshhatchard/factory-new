# macOS release runbook

Factory's Apple silicon download is in rehearsal. The public release process awaits owner review. Certificate acquisition, enabling production signing automation, and publishing a release each require separate owner approval. Confirm redistribution clearance for the artwork listed in the [README](../README.md) before shipping a bundle.

## Channel

`mac-stable-v1` is the Apple silicon (`arm64`) channel for published stable releases in `joshhatchard/factory-new`. A version such as `1.2.3` uses the tag `mac-stable-v1-1.2.3` and the asset `Factory-mac-stable-v1-1.2.3-arm64.zip`. Both signed bundle versions match `package.json`. The signed Info.plist binds the exact tag, canonical repository and app ID. Discovery checks the canonical GitHub release list for newer versions with the exact asset name and URL. The app verifies the installed and candidate bundles using an Apple-anchored Developer ID Application requirement with the pinned Team ID and Factory app ID.

The publisher pin in `src/product.js` starts unset. A reviewed change must set it to the Team ID independently confirmed by the owner. Package metadata and environment variables cannot supply the pin. A certificate renewal within that same Apple team can continue the release channel. Forks use their own app ID and repository and can distribute builds under their own publisher identity.

## Internal rehearsal

On an Apple silicon build Mac, use Node.js 22.12 or later and run `npm ci` followed by `npm run mac:release -- internal`. The manual **macOS internal release rehearsal** Actions workflow performs the same build with a read-only repository token. It uploads the ZIPs only in a private repository. The build uses ad-hoc signatures for Apple silicon execution. It requires no Developer ID identity or notary credentials.

The command writes a `DOWNLOAD-UNSIGNED` ZIP and a newer `UPDATE-FIXTURE-UNSIGNED` ZIP under `dist/macos-internal-*`. The fixture uses the separate `mac-internal-v1` tag namespace and is suitable for unpacking and rejection tests. Internal builds use manual updates. Keep both ZIPs internal and out of GitHub Releases.

On a clean Apple silicon Mac or disposable macOS VM, start with an empty Factory profile and no Factory checkout, Node build tools, or signing credentials. Bring only the internal download ZIP to that Mac. Expand it with Archive Utility, copy `Factory.app` to Applications, open it from Finder, and confirm that the setup window shows the Git, GitHub CLI, and engine checks. A quarantined internal build needs a per-app Gatekeeper exception on the test Mac. Keep Gatekeeper enabled. Verify that the setup screen can start before supplying project credentials. Then give the test user Git, GitHub CLI and sign-in, a supported signed-in engine, and the target project's tools to finish onboarding with a disposable project. Record the macOS version, hardware, archive name, launch outcome, and onboarding result for review.

## Signed release candidate

1. After the owner approves certificate acquisition and confirms the Team ID, use a reviewed canonical checkout with the publisher pin set. Set a new three-part version in `package.json` and keep package metadata and the lockfile in sync. Review the exact commit and proposed tag. Build on a trusted Apple silicon Mac with Node.js 22.12 or later, the locked dependencies and Xcode command-line tools.
2. Make the approved **Developer ID Application** identity available in the signing keychain. Set `FACTORY_DEVELOPER_ID` to its 40-digit fingerprint. Set `FACTORY_NOTARY_PROFILE` to the name of an authorized `notarytool` credential profile in Keychain. Run `npm run mac:release -- signed`. The command requires signing, an accepted notarization submission, and stapling. It reopens the final ZIP, verifies the signature and bundle metadata, validates the staple, and runs Gatekeeper assessment. Any failure aborts creation of the release-ready directory.
3. On a clean Mac, exercise the intended download with quarantine intact, expand and install it, start onboarding, and record that Gatekeeper accepts it without an exception. Exercise a signed upgrade between two versions with the same publisher and confirm the update and recovery checks below before approving distribution. See Apple's [notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
4. Get the owner's publication approval for the verified ZIP and exact tag. Publish only that ZIP on a stable release in the canonical repository. Review production automation and its access to credentials separately before enabling it.

## Migration gate for personal installs

Keep existing personal installations on the [local updater](SELF-UPDATE.md). Before documenting or enabling a move to Developer ID releases, rehearse it on a disposable copy of an existing personal installation and its data. Back up the bundle and `~/Library/Application Support/Factory`, including config, tickets and workspace references. Switch to a candidate with jobs drained. Verify the projects, settings and tickets open as before, check Screen Recording and App Management permissions and record any regrants, then confirm a same-publisher update works. Rehearse a failed launch and recovery by restoring the backed-up bundle and data, reopening Factory, and checking the same projects and settings. Keep the migration gated until the owner reviews the recorded data preservation, permission changes and recovery results.
