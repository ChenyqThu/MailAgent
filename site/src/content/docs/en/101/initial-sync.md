---
title: Initial Sync (CLI)
description: Once the App is installed and a mail source is set up, mail starts syncing by itself. You can follow the progress of a large mailbox in the App, with no commands to run. Developers running from source will find the CLI steps here too.
---

After you install the desktop App and finish [first-time setup](/en/101/onboarding/), the backend inside the App **starts syncing by itself**. It picks up new mail from that moment on, and brings your older mail into the local database as needed. You can follow the progress in the main window, and there are no commands to run.

## What the App does

Once it starts, the backend:

1. **Syncs new mail as it arrives**: it checks your mailbox every few seconds. New mail is fetched right away and classified by AI, if you've turned that on.
2. **Brings in older mail**: in the background, it pulls the past months or years of mail into the local database once, so you have an archive you can search.

None of this gets in your way. Open the App and you can read mail; older messages appear bit by bit, and you don't have to wait for the sync to finish.

## Checking the result

Once syncing is under way, open the mail list. Emails should keep appearing, each with a subject, sender, date, and mailbox. If AI classification is on, fields like priority and suggested action are filled in as well.

A few things to check:

- **No duplicates**: the same email shouldn't appear twice (duplicates are detected by `Message ID`).
- **Threads hold together**: replies on the same topic should be in the same thread.
- **Search works**: press `⌘K` and look for an email that has synced, using a word from its subject or body.

If you've turned on the Notion mirror, you can also open your Notion email database. Emails should keep appearing there, with fields such as `Message ID`, `Thread ID`, and `AI Priority`.

## How long a large mailbox takes

The first sync is a one-time job. How long it takes depends on the size of your mailbox and the mail source:

- **Small (a few thousand emails)**: usually a few minutes to a quarter of an hour.
- **Large (60,000–70,000 emails)**: possibly an hour or two, or longer. MailAgent is built with large mailboxes in mind; fetching one email takes about 1 second with AppleScript, or about 236 milliseconds with DavMail.

Older mail syncs in the background and doesn't stop you from seeing new mail as it arrives.

---

## For developers: running it from the CLI

:::note[Most people can skip this part]
If you use the desktop App, the backend handles syncing for you and you don't need the CLI. What follows is only for developers running the backend from source.
:::

### Full initialization in one command (recommended)

In most cases, one command does it:

```bash
source venv/bin/activate
mailagent init all --yes
```

`init all` runs the whole process in the right order, and `--yes` skips the confirmation at each step. In turn, it fetches mail into the cache, analyzes it, corrects properties, fixes critical problems, rebuilds the links between messages in a thread, and syncs new mail.

If you'd like to limit how much is fetched first, for example only the most recent 3,000 received and 500 sent emails, fetch the cache separately before running `init all`:

```bash
mailagent init fetch-cache --inbox-count 3000 --sent-count 500
mailagent init all --yes
```

### Step by step, when you need finer control

`init` has 7 actions, and you can run any of them separately, for example to pick up after one fails:

| Action | What it does |
|---|---|
| `fetch-cache` | Fetches mail into the local cache (limit it with `--inbox-count` / `--sent-count`) |
| `analyze` | Analyzes the mail in the cache |
| `fix-properties` | Corrects properties on Notion pages |
| `fix-critical` | Fixes critical problems |
| `update-parents` | Rebuilds the parent-child links in threads (`Parent Item`) |
| `sync-new` | Syncs new mail to Notion |
| `all` | Runs everything above in order |

For example, to rebuild only the thread links:

```bash
mailagent init update-parents --yes
```

:::tip[Let it run in peace]
For the first sync, run it in the background with PM2, or in a terminal you won't close, and get on with something else. `init` **can resume**: if it's interrupted, run the same command again and it carries on from where it stopped. Progress and errors go to the log; follow along with `tail -f logs/sync.log`.
:::

If not a single email has appeared after 10 minutes, it's probably stuck, not slow. Go through the [Troubleshooting FAQ](/en/101/troubleshooting/). The usual causes are missing permissions, an integration that isn't connected to the database, or field names that don't match.

You can also check with SQL how emails are spread across sync states in the local database, to make sure a lot of them aren't stuck as failed:

```bash
sqlite3 data/sync_store.db \
  "SELECT sync_status, COUNT(*) FROM email_metadata GROUP BY sync_status"
```

---

## Next up

- Want to see daily use? See **[Mail](/en/101/daily-inbox/)**.
- Can't find an email? See **[Search](/en/101/search/)**.

---

> Learn more: [README](https://github.com/ChenyqThu/MailAgent/blob/main/README.md) · [Command reference](/agent/commands/)
