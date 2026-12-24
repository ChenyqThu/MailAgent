---
title: Notification Center
description: The bell in the title bar collects everything that happens in the background—agent results, pending approvals, matter reminders, and system alerts. Browse by category, snooze, mark as resolved, or click to go straight to the source.
---

MailAgent does a lot in the background: syncing mail, classifying it with AI, running custom agents, writing reports. When any of that finishes, fails, or needs you, it lands under the bell in the title bar. The notification center is the one place for all of it.

## How it differs from Today

They're not the same thing. **Today** is a list of what's still waiting for you, and things disappear from it once you deal with them. The **notification center** is a record of what happened, and things stay under "Resolved" after you deal with them. The same thing, such as an agent run paused for approval, can show up in both: Today tells you it's still waiting, and the notification center tells you a run just paused. See [Today](/en/101/today/).

## What's under the bell

Click the bell in the title bar to open the panel. The number on it is how many you haven't read (above 99, it says "99+"). If any of them is a serious alert, the bell shows a red dot instead of a count.

"Mark all as read" is at the top of the panel, followed by five categories:

| Category | What it holds |
|---|---|
| All | Everything, newest first |
| Action | Things you need to deal with, such as an agent run waiting for approval |
| Reviews | Things to look over before you decide, such as updates a follow-up agent proposes for a matter, or suggestions for cleaning up your contacts |
| Results | How agent runs, background maintenance, and reports turned out |
| System | System alerts, such as sync problems, a dropped Feishu connection, or DavMail needing you to sign in again |

Notifications are grouped into "Today", "Yesterday", and "Earlier". When the same thing happens repeatedly, it's counted on a single entry (an alert that fires three times in a row shows "×3") instead of filling the list.

## What gets sent here

- Agent runs that finish, fail, or pause for approval
- Updates and signals raised by follow-up agents on your matters, and follow-ups that fail outright
- Finished reports
- Contact suggestions waiting for review
- Background maintenance jobs that finish, such as resyncing or bulk fetching
- System alerts: sync service problems, a dead-letter backlog, DavMail needing you to sign in again or being rate-limited, a dropped Feishu chat connection, an interrupted Redis event consumer, and background workers that crash once or repeatedly
- Files written to the Library by unattended runs
- App updates that are downloaded and ready
- AI chats that finished in the background

## What you can do with a notification

Hover over one and a "More actions" menu appears on the right:

- **Snooze**: be reminded again "In 1 hour", "Tomorrow morning", or "In 3 days".
- **Mark as resolved**: move it out of the list and into "Resolved". It won't bother you again.

Clicking a notification marks it as read and takes you to where it came from: an email, a matter, a chat, a report, or a settings page.

System alerts clear themselves. Once the problem behind one goes away, for example when a worker is healthy again, the alert is marked as recovered without you doing anything. As your DavMail sign-in gets close to expiring, you also get warnings in stages, leaving time to sign in again.

## System notifications

Some things also show a system notification, in addition to the notification center. Click it to switch to MailAgent and go to the right place. By default you get these for new mail marked Critical or Important that needs action, meeting reminders (10 minutes ahead), notifications in the "Action" category, and serious alerts. Results from background agents and reports, and ordinary alerts, only go to the bell.

To get more or fewer, go to **Settings → Notifications & Resident → "Channels by scenario"** and set each kind separately:

- **Email alerts**: whether to show them, for "Urgent only" or "Urgent and important (recommended)" (in the mail list, these priorities are called Critical and Important), and whether to include buttons on macOS. There are two: one opens the AI to draft a reply or follow up (AI 拟稿 / 跟进), the other reminds you again in an hour (1小时后提醒). Their labels are in Chinese only for now.
- **Meeting reminders**: how many minutes ahead, and whether to include a button to join.
- **Background jobs & system alerts**: where agent results, report results, and service alerts go.
- **Matter notifications**: only high-value ones, all of them, or none.

For emails, meetings, and background jobs you can choose "System + in-app notifications", "System notifications only", "In-app notifications only", or "Off". By default, there's no system notification while you're using MailAgent, or if Feishu has already sent you the same email.

The first time, you need to allow notifications from MailAgent in macOS. If none arrive, go to **Settings → Notifications & Resident → "System notifications & menu bar"** and click "Request permission & send test notification" to check.

## FAQ

- **Where do I set up briefs and the assistant's own reminders?** Under **Settings → Matters → "Proactive assistant"**, which covers brief time, work hours, and quiet hours. See [A More Proactive Assistant](/en/101/autonomy/).
- **Can I find a notification I've marked as resolved?** Yes, under "Resolved" in the panel. It isn't deleted.
- **Why don't some notifications say the problem is over?** A few sources, such as a failed sign-in to an outside service, only send a notification when something goes wrong and have no signal for when it's fixed. Reading one clears it from the bell's count, but you need to mark the entry as resolved yourself.
