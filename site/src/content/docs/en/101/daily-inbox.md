---
title: Mail
description: The icon rail, tabs, folder counts, and custom folder order, plus threads, filters and sorting, the AI fields on each email, and one-key translation—everything you need for handling mail day to day.
---

Mail is what you'll deal with most each day. This page covers how the workspace is laid out and the things you'll do most often.

## How the workspace is laid out

On the left of the desktop App is an always-visible **icon rail** (56px wide). Click an icon to switch to Calendar, Matters, Contacts, and so on. Next to it is a **second column** for whichever page you're on. For Mail, that column is the message list, with the "Compose" button and the folder menu at the top.

- `[` collapses or expands the second column. `]` expands it and moves focus to its first item, so you never have to reach for the mouse.
- When the second column is collapsed, hovering over an icon in the rail shows that page's list for a moment, so you can take a look without switching.

## Tabs

You can keep several things open in one window:

| Action | Shortcut |
|---|---|
| Open a new tab | `⌘T` |
| Close the current tab | `⌘W` |
| Reopen the tab you just closed | `⇧⌘T` |
| Cycle through tabs | `⌃⇥` / `⌃⇧⇥` |
| Jump to tabs 1–9 | `⌘1`–`⌘9` |

By default, clicking an email **reuses the same browsing tab**, so tabs don't pile up. To hold on to one, right-click the email and choose "Open in new tab", or click the pin on the tab, "Keep tab". A kept tab isn't replaced by your next click, and an email that's already open won't open a second time. A tab with an unsaved reply isn't replaced either. If you'd rather have a new tab for every click, turn on "Open each email in a new tab" under **Settings → General & Appearance → "Tab workspace"** (off by default).

## Folders and counts

The folder menu at the top of the list switches between Inbox, Outbox (the mail you've sent), Drafts, Flagged, All mail, and any custom folders you chose to sync. Each has a count next to it: unread for Inbox, total for Drafts, total for Flagged, unread for All mail, and unread for each custom folder. For the folders you use most, choose "Pin to list header" and they stay visible at the top, no menu needed (there is a limit to how many you can pin).

## Custom folders

MailAgent syncs your inbox and sent mail by default. If you have other folders in Outlook you want handled too, tick them in the "Custom folder sync" section under **Settings → Accounts & Sync → "Folders"** (DavMail only), save, and restart the background service to start syncing. The folders you add get everything the built-in ones do: AI classification, Notion sync, and full-text search.

Each synced folder has its own settings:

- **Icon**: choose from 24 animated icons; the folder menu shows the one you pick.
- **Notify**: whether new mail in this folder is pushed to Feishu. It's off for newly added folders; turn it on where you want it.
- **AI**: whether new mail is classified by AI. It's on for newly added folders; turn it off where you don't want it.
- **Order**: drag to rearrange. The folder menu follows this order.

The two switches and the order take effect right away, with no need to restart sync. The built-in folders (Inbox, Outbox, and so on) aren't affected by these switches, and their icons can't be changed.

## Threads

A thread is folded into a single row in the list. If any message in it is flagged or pinned, the folded row shows that mark. Click the row to unfold every message in the thread. Folding back is animated, with the rows below sliding up to fill the space (if you've turned on Reduce Motion, it happens instantly). In the reading pane, older messages are folded under "Earlier messages", with "Expand all" and "Collapse all".

## Filters, sorting, and shortcuts

The filter menu at the top of the list lets you combine conditions: Priority, Category, Flagged, Done, Addressed to me, and Has attachments. You can sort by Date, Sender, Subject, or Importance, in either direction.

Common shortcuts:

| Shortcut | What it does |
|---|---|
| `⌘K` | Search mail, Teams, matters, files, and people; type `/` for commands, such as switching mailboxes |
| `⌘,` | Open Settings |
| `?` | Open the shortcut list (the most complete one is here) |
| `J` / `K` | Next / previous email |
| `S` | Cycle the flag (not flagged → flagged → done → not flagged), same as clicking the flag button |
| `U` | Toggle read / unread |
| `E` | Mark as done (the "done" state of the flag); the email stays in its folder |
| `⇧E` | Archive, which moves the email to the archive folder (not available when the mail source is Mail.app) |
| `⌥T` | Translate the current email |
| `⇧⌘O` | Show unread only |
| `⌥⌘O` | Show flagged only |
| `⇧⌘A` | Show only mail with attachments |

## AI fields: understand an email at a glance

Select an email, and the top of the right-hand pane shows what the AI worked out when it arrived:

- **Priority**: Critical, Urgent, Important, Normal, or Low, also color-coded in the list.
- **Action**: what to do with it, such as "Reply needed" or "FYI".
- **Category**: where the email belongs. You can define your own categories.
- **Summary**: what it's about, without reading the whole thing. Summaries are written in Simplified Chinese for now, whatever language the email is in.

These aren't calculated in bulk later on. Each email is processed as it arrives, so the fields are already there when you open the list.

:::note[Where these fields come from]
They're produced by AI classification. Whether that runs through your own model provider or a Notion Agent depends on what you chose in [first-time setup](/en/101/onboarding/). If AI is off, the fields are empty, but sync, search, and reading work as usual.
:::

## One-key translation

Reading an email in another language? Press `⌥T` and the body is translated into Chinese, which is the only target language for now. Press it again to go back to the original, or have it translated again. The model and key for translation are in the "Email translation" section under **Settings → Models & AI → "Default models"**. If nothing happens, the key is probably missing or its test failed.

## Remote images are blocked by default

To protect your privacy, remote images in an email don't load on their own. You'll see "Blocked N remote images to protect your privacy." Click "Load images" and they load through a signed proxy, so your computer never connects directly to the image server the sender picked.

## Next up

- Dealing with a batch? Select several emails and a bulk action bar appears: mark as read, flag, mark as done, archive, pin, or move to another folder.
- Can't find an email? See **[Search](/en/101/search/)**.
- Ready to reply? See **[Writing, Replying, and Forwarding](/en/101/compose-reply/)**.
