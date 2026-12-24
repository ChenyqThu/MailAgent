---
title: Troubleshooting FAQ and Glossary
description: Startup problems, denied permissions, failed model connections, Notion authorization, stuck syncs, and dead letters—common problems in the current version and how to fix them, plus notes on syncing several folders and the knowledge base, and a glossary.
---

When something goes wrong, don't rush to change your settings. This page goes from symptom to fix, and most problems take only a few minutes. At the end are notes on a couple of advanced features and a glossary that explains, in plain words, terms you may run into in the App, the logs, or an error message.

## Installing and starting up

### macOS says the App "is damaged and can't be opened", or blocks it

MailAgent is signed with an Apple Developer ID and notarized, so you shouldn't see this after a normal download. If you do, the download was probably incomplete, or your download tool removed something macOS needs:

1. Delete the `.dmg` you downloaded and the installed `MailAgent.app`;
2. Download it again in your browser, directly from [GitHub Releases](https://github.com/ChenyqThu/MailAgent/releases);
3. Install it again.

### Windows says "Windows protected your PC" (SmartScreen)

This is expected, because the installer isn't code-signed yet. Click **More info**, then **Run anyway**. See [Install the Desktop App](/en/101/install-app/).

### It stays on the starting screen for a long time

After an upgrade, updating the database of a large mailbox can take a while. That's normal; let it finish and don't force the App to quit. If nothing seems to move for more than a few minutes, quit and open it once more. If that doesn't help, export a diagnostics bundle from Settings → General & Appearance → "About & updates" (see "Digging deeper" below) and attach it to your report.

### "Database check failed" (数据库校验失败) appears at startup

This message is currently shown in Chinese only. Early in startup, at most once every 24 hours, `mailagent serve` runs `PRAGMA quick_check` on `sync_store.db`, `agent_config.db`, and `ai_chat.db`. If they pass, it uses `VACUUM INTO` to write a rolling snapshot to `<DATA_ROOT>/data/backups/` (`<stem>-YYYYMMDD-HHMMSS.db`). If any of these databases fails the check, the backend writes `data/db_integrity_failure.json` and refuses to start. It **doesn't make or rotate backups** in that case, so your last good one is safe.

From a source checkout, you can run the recovery script (quit `MailAgent.app` or run `pm2 stop mail-sync` first):

```bash
# See which backups are available
./scripts/restore-db-backup.sh --list --stem sync_store
# Check the backup and preview the steps (changes nothing)
./scripts/restore-db-backup.sh --stem sync_store --dry-run
# Restore (keeps a copy of the damaged database, removes -wal/-shm, runs quick_check, and clears the marker)
./scripts/restore-db-backup.sh --stem sync_store
```

To do it by hand (`DATA_ROOT` is `~/Library/Application Support/mailagent-frontend/` for the installed App, or the root of the repository when running from source):

```bash
# 0) Make sure MailAgent.app is closed, or run pm2 stop mail-sync, so nothing has the database open
# 1) Keep a copy of the damaged database, and delete the -wal / -shm files that belong to it
#    (a VACUUM INTO backup is a single standalone file; the old WAL must not be replayed onto it)
mv "<DATA_ROOT>/data/sync_store.db" "<DATA_ROOT>/data/sync_store.db.corrupt"
rm -f "<DATA_ROOT>/data/sync_store.db-wal" "<DATA_ROOT>/data/sync_store.db-shm"
# 2) Copy the latest backup into place and check it
cp "<DATA_ROOT>/data/backups/sync_store-<timestamp>.db" "<DATA_ROOT>/data/sync_store.db"
sqlite3 "<DATA_ROOT>/data/sync_store.db" "PRAGMA quick_check"   # should print: ok
# 3) Clear the failure marker, then restart the App / mail-sync (mail since the backup is filled in incrementally)
rm -f "<DATA_ROOT>/data/db_integrity_failure.json"
```

`agent_config.db` and `ai_chat.db` work the same way; replace `sync_store` with `agent_config` or `ai_chat`.

## Mail source

### macOS: automation permission for Mail.app was denied

If your mail source is AppleScript, MailAgent needs to control Mail.app to mark mail as read, flag it, and draft replies:

1. Open **System Settings → Privacy & Security → Automation**;
2. Find `MailAgent` and turn on `Mail` under it.

If MailAgent **isn't** in the list, do something in the App that needs this permission, such as drafting a reply to any email. That triggers the request; then go back and turn it on.

### macOS: Full Disk Access isn't granted

AppleScript needs this to read Mail.app's own data. Go to **System Settings → Privacy & Security → Full Disk Access**, click **+**, and add `MailAgent.app`. You don't need it with DavMail.

### Windows: Outlook keeps asking for permission, or isn't supported

- Make sure you have **classic Outlook** installed, not the new "New Outlook". The new one has no automation interface, so MailAgent can't connect to it.
- On first run, Outlook says a program is trying to access it. Choose **Allow access** and pick the longest duration. If it asks again every time you start, check which duration you chose.

### DavMail can't connect, or says the sign-in has expired

Go to **Settings → Accounts & Sync → "Mail account & connection"** and check the status of "Built-in DavMail":

- If it says "Installed (stopped)", click "Start".
- If it says "Running" but no new mail arrives, your work account sign-in has probably expired. Open "Re-authorize / switch account" and sign in again; see [When the sign-in expires](/en/101/davmail-setup/#when-the-sign-in-expires).

If you run DavMail separately yourself, see [Confirm DavMail is running](/en/101/davmail-setup/#confirm-davmail-is-running) on the same page.

## AI and Notion

### The model connection test fails

Go to **Settings → Models & AI → "Model providers"** and check that provider's settings:

1. Is the API address (Base URL) right? With an official template you normally don't need to change it;
2. Has the API key expired, or was it typed in wrong?
3. Can your network reach that provider?

After fixing it, run the connection test again.

### One-click Notion authorization fails

Common causes and what to do:

| What happened | What to do |
|---|---|
| Authorization was cancelled | Your existing settings aren't affected; click "Connect Notion" again |
| Authorization wasn't finished within 5 minutes | Start again, and complete it promptly in the browser window that opens |
| A local port is in use | Close whatever is using port 9280 or 9281, then try again |
| No database was found | Authorize again and choose to copy the official template, or tick the pages that contain your email and calendar databases |

You can also skip one-click authorization and enter a token and database IDs by hand, or not use Notion at all. Sync, search, and AI classification work either way.

## Sync

### Mail isn't syncing, or the App seems stuck

First check whether the background service is running; restarting the App usually fixes it. If it stays stuck, check your network and your mail source (is DavMail running? is Outlook still signed in?).

### Syncing past mail says "Only covered back to" a certain date

With DavMail, the mailbox is only visible over IMAP for a recent period, which keeps large mailboxes from slowing sync down. Older mail outside that period can't be filled in. The App tells you honestly how far back it got instead of reporting complete success.

### Some mail went into the dead-letter queue

After several failed attempts, an email is set aside in the dead-letter queue and no longer retried automatically, so repeated failures don't drag everything else down. You're told in the notification center, once when it starts and once when it recovers. A few dead letters usually come from an email with an unusual format or a brief network problem. Developers running the backend from source can retry them from the command line:

```bash
mailagent admin dead-letter list
mailagent admin dead-letter retry <internal_id>
```

## Digging deeper

If you use the installed App, go to the "Diagnostics" section under **Settings → General & Appearance → "About & updates"** and click "Export bundle". It packs the last 7 days of logs and a copy of your settings with private details removed, ready to attach when you report a problem.

Developers running the backend from source can read the log directly:

```bash
tail -f ~/Documents/MailAgent/logs/sync.log     # log location when running from source
```

The installed App's logs are in `logs/` inside the data folder (`~/Library/Application Support/mailagent-frontend/logs/`; see [Where your data is](/en/101/updates/#where-your-data-is)).

---

## Advanced features

### Syncing several folders (DavMail only)

By default, MailAgent only syncs your inbox and sent mail. If you've organized mail into your own folders in Exchange, add them in the "Custom folder sync" section under **Settings → Accounts & Sync → "Folders"**. They're treated exactly like your inbox, with AI classification, Notion sync, full-text search, and all the same actions, and each folder has its own icon and its own switches for notifications and AI classification.

### Knowledge base (KOS)

KOS is a knowledge base that brings together your mail, personal notes, and product knowledge, so the AI can check what's already known before it writes a reply or answers you. It's off by default. Set it up under **Settings → Knowledge & Integrations → "Knowledge brain (KOS)"**, starting with the credentials for the external knowledge base. Once it's on, the most visible change is that answers in AI Chat cite their sources instead of just stating a conclusion. Without credentials it simply does nothing, and nothing else is affected.

---

## Glossary

Words you may run into in the App, the logs, or an error message:

| Term | In plain words |
|---|---|
| **Local-first / SSoT (single source of truth)** | Which copy of the data counts. For MailAgent it's the database on your computer; Notion is only an optional mirror. |
| **Dead letter** | An email that failed to sync several times and has been set aside without further retries. It needs a manual retry, or clears up once the problem does. |
| **DavMail** | A small program on your computer that lets MailAgent talk to Exchange / Microsoft 365 using standard protocols (IMAP / SMTP / CalDAV). |
| **Outlook on this computer (outlook_com)** | On Windows, reading and writing mail directly through the classic Outlook you're signed in to. |
| **AppleScript backend** | On macOS, reading and writing mail directly through Mail.app. It's the default, with nothing extra to install. |
| **Approval card** | The card that comes up when an agent asks to do something that changes things. It's the default checkpoint for sending mail, running commands, and so on. |
| **Capability card** | A card in a custom agent's settings that groups permissions by purpose. Each one has a level that decides what the agent can touch. |
| **FTS5** | The search engine behind full-text search, covering email bodies and attachment text. |
| **Follow-up agent** | A read-only helper inside a matter. It looks for new evidence regularly and proposes updates, but never changes the matter itself. |

:::note[How the EWS shutdown affects you]
Microsoft blocks its old EWS interface by default from 2026-10-01. The DavMail built into the App uses the new one and isn't affected. Only an older DavMail you run yourself needs attention; see [EWS Shutdown and Graph Migration](/en/101/davmail-setup/#ews-shutdown-and-graph-migration).
:::

> Still stuck? Report it on [GitHub Issues](https://github.com/ChenyqThu/MailAgent/issues). Attaching the diagnostics bundle helps us find the cause faster.
