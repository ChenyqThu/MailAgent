---
title: Teams
description: Sync your Microsoft Teams one-on-one chats, group chats, channels, and meeting chats to your computer, and read, search, and reply to them next to your mail. The assistant spots what you need to do and can draft replies. Off by default; turn it on and sign in first.
---

Once it's on, MailAgent syncs your one-on-one chats, group chats, channels, and meeting chats from Microsoft Teams to your computer. You can read messages here, search your history, and reply directly, or have the assistant sum up a conversation or draft a reply.

Messages are stored in the local database on your computer, and your sign-in is kept only in the App's local data folder.

## Turning it on

Teams is off by default, so you won't see it in the left navigation at first.

1. Go to **Settings → Accounts & Sync → "Microsoft Teams"** and turn on "Sync Teams".
2. Click "Sign in" and sign in with your work account in the window that opens. This step only works in the desktop App.
3. Once you're signed in, "Teams" appears below "Mail" in the left navigation, and messages start syncing.

The first time, you get the list of conversations first, and older messages fill in gradually: about 90 days for one-on-one chats, 30 days for group chats, and 14 days for channels you follow. To stay within Teams' rate limits, this is spread over a few hours. You can use it normally in the meantime.

## Reading messages

The conversation list is on the left. You can filter it by "All", "Needs reply", "@Me", or "Unread", or show only one-on-one chats, group chats, channels, or meetings. Three buttons sit at the top of the list: "Sync Now", "Channels", and "Pause Teams Sync".

"Needs reply" collects two kinds of messages: ones that @-mention you in a group or channel, and questions people ask you in a one-on-one chat. Once you've replied in that conversation, they clear by themselves.

The search box looks through messages already synced to your computer. If you search in Chinese, type at least two characters. For anything older, click "Search older messages on Teams". The `⌘K` [search](/en/101/search/) has a "Teams" category too.

By default, reading a message here only updates your place on this computer; in Teams itself it stays unread. To keep the two in step, turn on "Auto-sync read status to Teams" under **Settings → Accounts & Sync → "Microsoft Teams"**, or click "Sync Read" in a conversation.

## Replying

Write in the box at the bottom of the conversation. Markdown works, and typing `@` lets you mention a member. You can attach files and images up to 15 MB each; in channels, only images for now. Anything you leave unfinished is saved as a draft.

After you press `⌘↩` or click "Send", you have 10 seconds to undo. To take back something already sent, choose "Recall / delete" on your own message.

Hover over a message and you can also quote it in a reply, reply to its thread in a channel, copy it, have the AI draft a reply, create a matter from it, or link it to an existing [matter](/en/101/matters/).

## Getting help from the assistant

Click "Insights" at the top right of a conversation to open a side panel:

- **Agent Proposed Drafts**: replies the assistant has drafted. They're never sent on their own. Choose "Insert into composer" to edit one first, or "Approve & Send".
- **Needs Reply**: questions and @-mentions in this conversation you haven't answered. You can jump to the original message, click "Mark solved", be reminded again in an hour, or dismiss it.
- **Conversation Digests**: the main points of what's unread and what happened today, each linked to the original message. Automatic digests are off by default; click "Enable unread digests" to turn them on. You can change the model under **Settings → Models & AI → "Default models"**.

For one-on-one chats and messages that @-mention you, the assistant also checks whether there's something for you to do, and if so puts it in [Tasks](/en/101/tasks/) and [Today](/en/101/today/). It leaves group chats alone unless you're mentioned. To have it keep an eye on a particular group, click "Watch this group" in "Insights".

When the assistant asks first and when it goes ahead depends on "Autonomy"; see [A More Proactive Assistant](/en/101/autonomy/). Whichever level you choose, it always asks before sending a Teams message.

## Meeting chats

On macOS, Teams meetings in your [calendar](/en/101/calendar/) are matched to their meeting chats automatically; click "Open Meeting Chat" to go there. If one wasn't matched, you can link it by hand. After the meeting, click "Sync Transcripts". If the meeting has a transcript, you can read it by speaker and search inside it.

## Limits and FAQ

- **Your sign-in expires.** At most companies it lasts up to 30 days. Around that time, a message appears at the top of the list; click "Re-authenticate" and sign in again. The history you already have isn't affected.
- **Some conversations only sync messages that @-mention you.** That's the case for channels you don't follow, and for groups of more than 50 people where you haven't said anything in the last 30 days. For a channel, open "Channels" and follow it to sync everything.
- **Muted or hidden conversations only keep their basic details up to date**; their messages aren't synced.
- **Before you approve the assistant's draft, you may have to tick a box confirming who it goes to.** This happens when the conversation includes people outside your organization, has more than 10 members, or its member list hasn't been checked yet.
- **Want to stop it for a while?** Click "Pause Teams Sync". It goes offline, and you can still read and search everything already synced.
- **Want to keep less history?** Fill in "Local retention days" under **Settings → Accounts & Sync → "Microsoft Teams"**, and older messages and images are cleaned up regularly.
