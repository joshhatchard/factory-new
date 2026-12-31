# Troubleshooting Factory

## Install or open Factory

- Check `node --version` and the [source build requirements](../README.md#requirements). Run the installer from the Factory checkout and check the first error in its output.
- Open **Factory** from Applications or Spotlight if macOS hides the menu-bar icon. The sidebar's **…** menu includes Factory actions. **Settings → General → Show in Dock** makes the app easier to find.
- For startup errors, open `~/Library/Logs/Factory` and look at `main.log`. You can also run `/Applications/Factory.app/Contents/MacOS/Factory` in Terminal to see startup output.
- For the optional updater, see [bootstrap and recovery](SELF-UPDATE.md).

## Capture feedback

- Open **System Settings → Privacy & Security → Screen Recording** (called **Screen & System Audio Recording** on some macOS versions) and allow Factory. Restart Factory after changing the setting. You can submit text feedback while capture is unavailable.
- If macOS lists permission as enabled but capture still fails, try **It's on, try anyway** in Factory. If Factory was re-signed and macOS still has the old permission entry, remove that entry, request capture again, and restart after granting permission.
- If the shortcut conflicts with another app, change it in **Settings → Feedback** or use **Give feedback…** from the menu bar.

## GitHub, apps, and tickets

- Run `gh auth status` and confirm the GitHub account can open issues and push to the registered repository. For HTTPS Git authentication, run `gh auth setup-git`.
- If an app fails to start, confirm its run command works from its checkout and check its log on the **App** tab. For a skipped update, check the selected branch and look for uncommitted changes.
- If a ticket stays queued, check **Pause fixing**, engine availability, and the ticket's usage and review status. Open **Engine log** on the **Tickets** tab for details.
