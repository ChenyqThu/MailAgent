---
title: What Is MailAgent
description: A local-first personal AI workspace that starts from email—mail, Teams, tasks, matters, calendar, contacts, and a library live in one place, and a team of named, bounded agents handles the routine work while you weigh in on exceptions and decisions.
---

## In one sentence

**MailAgent is a local-first personal AI workspace built around email.** Mail is read, classified, summarized, and drafted the moment it lands. Matters, calendar, contacts, and files are the things you work on. A team of named, bounded agents handles the routine, and you only step in for exceptions and decisions that matter—every conclusion can be traced back to the source.

It runs on your own machine, and the email body, attachments, and search index all live in a local database. That is what "local-first" means here: your data belongs to your machine first, and Notion is only an optional mirror.

:::tip[Where to start]
Follow the sidebar: install the [desktop App](/en/101/install-app/), walk through [first-time setup](/en/101/onboarding/), and within a few minutes you will see your first AI-processed email.
:::

## Capability map

MailAgent is a single desktop App with sync and AI built in—no separate Python or CLI install. Everything below is available out of the box or one toggle away.

| Domain | In one line | Learn more |
|---|---|---|
| **Today** | Everything that needs your attention today, in one page: decisions waiting on you, messages to reply to, what the assistant is doing and has already done, and the meetings and deadlines coming up. | [Today](/en/101/today/) |
| **Tasks** | One list for the things to do from your mail, Teams, calendar, and matters. Do each one yourself or hand it to the assistant. | [Tasks](/en/101/tasks/) |
| **Mail** | Processed on arrival: category, priority, summary, and a suggested action are written into the email itself; body and attachments are fully indexed for search. | [Mail](/en/101/daily-inbox/) · [Writing, replying, and forwarding](/en/101/compose-reply/) · [Search](/en/101/search/) |
| **Teams** | One-on-one chats, group chats, channels, and meeting chats sync to your machine, where you can search, reply, and have the assistant draft. Off by default; sign in to turn it on. | [Teams](/en/101/teams/) |
| **Calendar** (macOS) | Mailbox events, matter deadlines, and agent schedules aggregate onto one view, with drag-to-reschedule. | [Calendar and meeting invites](/en/101/calendar/) |
| **Matters** | Turn something you need to move forward into an object: background and goal, action items, stakeholders, linked resources, and a progress timeline. A follow-up agent only proposes updates—you accept them one by one. | [Matters](/en/101/matters/) |
| **Contacts** | Profiles are built automatically from mail and meetings and merged by email address; AI-generated profiles cite their evidence. | [Contacts](/en/101/contacts/) |
| **Library** (macOS) | Mount local folders and gather email and chat attachments into one file tree. Files stay where they are; what an agent can write is enforced by the server. | [Library](/en/101/library/) |
| **AI Chat** | Summon the main agent from anywhere, `@`-mention an email, matter, file, or another agent; choose from many model providers. | [AI Chat](/en/101/ai-chat/) · [Models and providers](/en/101/models/) |
| **A more proactive assistant** | The assistant spots things to do in new messages on its own. Set Autonomy to Careful and it asks first; set it to Proactive and it goes ahead when it is confident. Anything to be sent waits for you. | [A more proactive assistant](/en/101/autonomy/) |
| **Team & custom agents** | The main agent has a name and an avatar; custom agents wake on schedules, new mail, calendar changes, or before meetings, and every run leaves a complete record. | [Team & custom agents](/en/101/team-agents/) |
| **Reports** | Daily, weekly, and monthly reports with statistics computed by code; every number and citation links back to the source. | [Reports](/en/101/reports/) |
| **Notification center** | A persistent panel for pending approvals, agent results, and system alerts, with a badge on the bell icon. | [Notification center](/en/101/notifications/) |
| **Connectors** (MCP) | Bring external services such as Notion, Jira, or GitHub into the conversation, or hand inbox capabilities to your own agent. | [Connectors](/en/101/connectors/) |
| **Feishu chat** | Talk to the main agent in a Feishu direct message and approve actions with a button. | [Feishu chat](/en/101/feishu/) |
| **iPhone app** | Read mail, calendar and Teams on your phone, send the replies it has written, and ask the assistant. Scan one code to connect it to your computer. It's a beta for now. | [On your iPhone](/en/101/phone/) |

> Most capabilities work out of the box or are one toggle away. Model access, Notion, and Feishu need your own key or authorization before they turn on.

## Three things that set it apart

**1. Processed on arrival, not in after-the-fact batches.** Category, priority, summary, and suggested action are written the moment an email arrives. Today gathers what needs your attention so you don't have to re-scan the inbox yourself.

**2. The AI writes the prose; the code guards the numbers.** Statistics, links, and email IDs in reports and profiles are deterministically generated by code; the AI is only responsible for wording and grouping. If something is wrong, it is at most a phrasing issue, never a fact—and every citation can be clicked back to the original email.

**3. Local-first, with bounded writes.** Mail, the index, and files live on your own machine. Every tool has an approval tier—sending mail, running commands, and changing agent configuration default to requiring your confirmation. What an agent can write to is decided by the server, not by the agent itself.

## System requirements

| Item | Requirement |
|---|---|
| macOS | 12 (Monterey) or later, **Apple Silicon** (M-series). |
| Windows | Windows 10 / 11, x64. |
| iPhone (optional) | iOS 26 or later, with 6.0.0 or later on your computer. |
| Mailbox | A corporate Exchange / Microsoft 365 mailbox (bridged via DavMail), or a signed-in classic Outlook on Windows; macOS can also use a local Mail.app account. |
| Model access | Bring your own API key for a model provider (pick from several built-in official templates), or point at a self-hosted OpenAI/Anthropic-compatible relay. |
| Notion (optional) | Not required—sync, search, AI classification, matters, contacts, and the library all run locally. A Notion workspace is only needed if you want an additional mirror there, and one-click authorization sets it up. |

:::caution[Running your own DavMail?]
The built-in DavMail under **Settings → Accounts & Sync → "Mail account & connection"** uses the Microsoft Graph API, so the EWS shutdown does not affect it. Classic Outlook on Windows and Mail.app on macOS are not affected either. A DavMail you installed yourself that still uses EWS is: Microsoft blocks EWS by default from **2026-10-01** and retires it completely on 2027-04-01. Switch to the built-in DavMail; see [Connect Your Corporate Mailbox via DavMail](/en/101/davmail-setup/).
:::

## Next up

- Not installed yet? Start from **[Install the Desktop App](/en/101/install-app/)**.
- Want to see daily use first? Skip to **[Today](/en/101/today/)** and **[Mail](/en/101/daily-inbox/)**.
- Running into problems? See the **[Troubleshooting FAQ](/en/101/troubleshooting/)**.

---

> Learn more about the full project: [README](https://github.com/ChenyqThu/MailAgent/blob/main/README.md)
