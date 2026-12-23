---
title: Team and Custom Agents
description: The Team page is where every agent lives—built-in agents, the custom agents you create, and matter follow-up. Configure them and see what they've done. Each one wakes on the triggers you set, works within the permissions on its capability cards, and leaves a complete record of every run.
---

Every agent in MailAgent that works on its own is on the Team page: the main agent, with its own name and avatar; the built-in agents for matter follow-up, daily and weekly reports, search, email preprocessing, weekly project sync, contact profiles, and contacts governance; and the custom agents you create. Come here to see what an agent has been up to, or to change its triggers or what it's allowed to do.

## Finding your way around

On the left is the list of members in two groups, "Built-in" and "Custom". You can collapse either one, and it stays that way. Select a member and its timeline appears on the right, with chats and runs in order.

Each run is a complete conversation in itself: what triggered it, its thinking, the tools it used, and the result, laid out in order. You can scroll through it like any chat. If a run produced a report, you can expand the full text right there (it's collapsed by default and loads when you open it). Every record shows what triggered it and when: by hand, on a schedule, new mail, a calendar change, or an upcoming meeting.

Matter follow-up is listed on the Team page too, but it works matter by matter. Chats start on the page of the matter itself, and runs are recorded in that matter's timeline, so "Matter follow-up" here is only a way in. See [Matters](/en/101/matters/).

## The main agent's name and avatar

The main agent, the one you chat with by default, can have its own name and avatar. The name shows up in messages like "… thinking…" and in the title of the chat panel. It also has an identity document you can edit, which sets its tone and boundaries and takes effect in the next chat. See "Memory and the identity document" in [AI Chat](/en/101/ai-chat/).

## Built-in agents

Built-in agents are listed under "Built-in". Apart from "Matter follow-up", their names are currently shown in Chinese, even with the App in English. What you can change depends on the agent, for example:

| Agent | Name in the list | What you can change |
|---|---|---|
| Daily and weekly reports | 邮件日报, 邮件周报 | Schedule, model, prompt, how far back to look, and which priorities include the full body |
| Search | 邮件搜索 | Model, prompt |
| Email preprocessing | AI 邮件预处理 | On/off, model, fallback models, which identity documents to include, where to look for reference context, whether to mark mail as read afterwards, and the full classification prompts (one for incoming mail, one for sent mail; edit them directly and changes apply as soon as you save) |
| Weekly project sync | 项目周报同步 | Trigger rules |

The on/off switch for email preprocessing can only be changed in the desktop App; it's read-only in the remote web app. When you ask the assistant in a chat to change a built-in agent, it needs your approval every time, and that can't be turned off.

## Creating a custom agent

There are four ways:

- **Fill in a form**: click "New agent" on the Team page and enter its name, purpose, model, triggers, and capabilities.
- **Describe it in a chat**: tell the main agent what kind of agent you want. It asks about anything missing, such as when to run and what it may do, then creates it once you confirm.
- **Use a template**: there are four to start from, "Meeting prep", "Mail digest", "Follow-up tracker", and "Meeting scribe". Each comes with its triggers and capabilities set; adjust the details and it's ready.
- **Import an agent plugin**: imported agents always start turned off, and you turn them on after checking them. If one refers to a skill, connection, or model you don't have, the import still works, and you get a list of what's missing.

When you create or change an agent in a chat, the approval card shows what's different before and after. Like all "creating and editing custom agents", this always needs approval; see [Permissions and Approvals](/en/101/approvals/).

## Triggers

An agent can have several triggers, and any one of them is enough to start a run. Each trigger can be turned on or off separately. New ones start turned off, so you can test by hand first. Within a single trigger, all of its conditions have to match.

The kinds of triggers:

- **Schedule**: pick from menus instead of writing cron expressions. Every N days, every N weeks (on one or more weekdays), or every N months (on a date, or something like "the second Tuesday"), plus a time. The App repeats your choice back in a sentence and lists the next few actual run times. If a month doesn't have the date you picked, you choose whether to skip it or run on the last day.
- **Email event**: filter by sender, subject (regular expression), folder, or thread ID. In an open email's menu, "Create follow-up Agent for this thread" opens the form with that thread already filled in.
- **Calendar change**: runs when an event is created or its title, organizer, attendees, location or meeting link, agenda, or cancelled status changes. A change to only the start or end time doesn't count.
- **Before start**: runs a number of minutes, hours, or days before a meeting (one day by default). You can narrow it down by title, organizer, attendees, or calendar name.

## Capability cards and individual tools

When you create or edit an agent, its permissions are grouped by purpose into capability cards. Each card has a level, such as Off, Read-only, or something higher, so you don't need to know the names of individual tools:

- **Email**: Read, Organize, or Draft
- **Calendar**: Off, Read, or Write (writing always needs approval, and no rule can skip it)
- **Knowledge**: identity documents, skills, and the knowledge base
- **Chats**: "Own only" (its own history) or "All agents" (everyone's history)
- **Reports**: Read or Produce
- **Web**: Off, "Allowlisted domains only", or "Fully open"
- **Commands & local files**
- **External services**: Off, Read-only, or Writable
- **Library**: Off, Read-only, or Writable (writable covers "Agent docs" and any folder you've made writable, but not "My docs")

For finer control, open "Advanced: individual tools" and tick them one by one. The capability card then tells you that only some of that level's tools are on.

Whether an agent asks before flagging, archiving, pinning, resyncing, or drafting mail on automatic runs depends on "Autonomy". It can follow the main setting or have its own; see [A More Proactive Assistant](/en/101/autonomy/). Other writing actions need approval each time by default. After saving, you can add rules under "Automation policy" in the agent's settings to let some of them through. These rules are separate from the approval settings for your own chats.

## Web access

The "Web" card has three levels: "Off"; "Allowlisted domains only", where only sites matching the domain rules you've created skip approval; and "Fully open", where any URL skips approval. The last one carries a risk that content could be sent out hidden inside a URL, so turn it on with care.

## Run limits

Each agent has two limits: how many times it can run per day, and how long a single run can take. The default for a single run, 30 minutes, is also the maximum; you can lower it but not raise it. The run history shows the steps, tokens, and time each run took. If the daily limit has been reached and a run would have started, a "Skipped" record is left, so nothing goes missing without a trace.

## Handing work over with @ in a chat

Type `@` in the message box, and the "Agents" group lists the custom agents that are turned on. Mention one to give it the task directly. It works in its own separate chat and brings the result back to yours. If it takes a while, you'll see "Running" in the meantime. It doesn't hold up your chat, and you can stop it at any time.

Agents that can only read start without extra confirmation. Agents that can write, go online, or run commands need your confirmation first. Custom agents can't call each other, so work is never passed along a chain.

## FAQ

- **I changed a trigger, but nothing happens.** Check that the trigger itself is turned on; new ones start off.
- **Can an agent run with no confirmation at all?** You can set Autonomy to "Proactive", or add approval rules for a particular agent. But sending mail, running commands, installing skills, and creating or editing custom agents always need approval; the approval level of those can't be changed.
- **Does an imported agent start running right away?** No. It starts turned off, and you turn it on after checking it.
