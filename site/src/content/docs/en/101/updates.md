---
title: Updates, Upgrades, and Uninstalling
description: How in-app updates work, how to upgrade by hand, why you can't go back once the database has been upgraded, and how to uninstall or start over.
---

This page covers three things: moving the desktop App to a new version, why a database upgrade can't be reversed, and how to uninstall or reset. Upgrading doesn't erase your mail, and you don't have to go through the setup wizard again afterwards.

## In-app updates

The App checks for updates about 10 seconds after it starts, then again from time to time. This works on both macOS and Windows:

1. When there's a new version, a message appears under **Settings → General & Appearance → "About & updates"**. You can also click "Check for updates" there.
2. Click **Download update**.
3. When the download finishes, click **Restart & install**. The App restarts and finishes the upgrade.

:::note[The Windows installer isn't code-signed yet]
Updates still download and install as usual. If Windows shows a SmartScreen prompt, confirm it the same way you did the first time (see [Install the Desktop App](/en/101/install-app/)).
:::

## Upgrading by hand

If in-app updates don't respond, or you want a particular version, download the installer for your system from [GitHub Releases](https://github.com/ChenyqThu/MailAgent/releases).

### macOS

```bash
# 1. Quit the old version
osascript -e 'tell application "MailAgent" to quit'

# 2. Replace the old version in /Applications (wait until this finishes)
ditto ~/Downloads/MailAgent.app /Applications/MailAgent.app

# 3. Open it only after the replacement is done
open /Applications/MailAgent.app
```

:::caution[One step at a time]
Finish each step before starting the next: **quit, replace, open**. If the App starts while it's being replaced, it's only half there and crashes on launch with a missing library. If that happens, delete `/Applications/MailAgent.app` and replace it again in full.
:::

### Windows

Double-click the downloaded `.exe` and run the installer. It upgrades in place, so you don't need to uninstall the old version first.

## Database upgrades only go one way

The structure of MailAgent's local database changes between versions. **After you install a new version and start it, the database is upgraded automatically, and this can't be reversed.** An older version of the App can't open that database afterwards.

:::caution[Before you upgrade]
If you may need to go back to the old version, back up the data folder first (see "Where your data is" below), or try the new version in a test environment. With a large mailbox, the upgrade on first launch can take a while. Let it finish, and don't force the App to quit partway through.
:::

## Where your data is

The installed App keeps its data in the system's application data folder, not under `~/Documents`:

| System | Location |
|---|---|
| macOS | `~/Library/Application Support/mailagent-frontend/` |
| Windows | `%APPDATA%\mailagent-frontend\` |

It holds the mail database (`data/sync_store.db`), attachments, logs, and settings. Don't delete this folder when you reinstall or fix a problem; that would wipe your whole local mail archive.

## Uninstalling completely

### macOS

```bash
# 1. Quit the App
osascript -e 'tell application "MailAgent" to quit'

# 2. Delete the App itself
rm -rf /Applications/MailAgent.app

# 3. Delete the data folder (mail archive, index, attachments, and settings are all here; this can't be undone)
rm -rf ~/Library/Application\ Support/mailagent-frontend/

# 4. (Optional) Remove keys saved in the keychain
security delete-generic-password -s ink.chenge.mailagent -a cli-api-key 2>/dev/null || true
security delete-generic-password -s ink.chenge.mailagent -a llm-api-key 2>/dev/null || true
security delete-generic-password -s ink.chenge.mailagent -a llm-translate-api-key 2>/dev/null || true
security delete-generic-password -s ink.chenge.mailagent -a custom-api-key 2>/dev/null || true
security delete-generic-password -s MailAgent-SkillSecrets 2>/dev/null || true
```

### Windows

Uninstall MailAgent under **Settings → Apps** in Windows, then delete the data folder `%APPDATA%\mailagent-frontend\` by hand. This also wipes your whole local mail archive.

## Resetting without uninstalling

If your settings are in a mess and you want to set things up from scratch, delete `.env` (the settings file) in the data folder and restart the App. The first-time setup wizard starts again. **Don't** delete `data/sync_store.db`, or all your mail will have to be synced again from the beginning.

## FAQ

- **It crashes on launch after an upgrade, or says a library is missing.** Most likely the steps overlapped during a manual upgrade on macOS and the App was damaged. Delete `/Applications/MailAgent.app` and replace it again in full.
- **My settings are gone after an upgrade.** They're normally kept. If they really are gone, go through [first-time setup](/en/101/onboarding/) again. You won't lose any mail.
- **Can I back up before upgrading?** Yes. Copy the data folder (see the table above) before you upgrade, and keep the copy until you're sure the new version works. Once a new version has upgraded the database, an old version can't open it, so make the backup **before** upgrading.
