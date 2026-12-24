---
title: A More Proactive Assistant
description: Autonomy has two levels, Careful and Proactive. They decide whether the assistant asks before acting on something new or goes ahead when it's confident. Work hours, quiet hours, briefs, and budgets decide when it comes to you.
---

When new mail and Teams messages come in, the assistant reads them in the background to see whether there's something for you to do. This page covers two things you can set: how far it may go on its own, and when it comes to you. They are under **Settings → Matters**, in "Autonomy" and "Proactive assistant", and take effect right away.

## Autonomy: Careful or Proactive

The idea fits in one sentence: if it can be undone, it just does it; if it can't, it asks you.

- **Proactive** (default): goes ahead when it's confident and shows you the result. Anything to be sent waits for you to press send.
- **Careful**: asks first when something new comes up, and starts only after you agree.

Here is how the two levels compare for each kind of action:

| What the assistant wants to do | Careful | Proactive |
|---|---|---|
| Read mail and Teams, look things up | Just does it | Just does it |
| Add the tasks it spots to the list, and start the ones the assistant can do | Asks first | Does it when confident, can be undone |
| Write the result into the task once the assistant finishes it | Asks first | Does it, can be undone |
| Save a reply to Drafts while working on a task | Doesn't | Just does it |
| Write the reply ahead when one reply would settle it | Doesn't | Writes it, you send |
| Mark tasks the assistant added as done once it sees you replied | Doesn't | Does it, can be undone |
| Custom agents flagging, archiving, pinning, resyncing or drafting mail on automatic runs | Asks first | Just does it |

For example, Nora writes to ask you to confirm by Friday that you've received the spring supplier contract. On "Proactive", the assistant adds this to your list and has a reply ready for you to send. On "Careful", it only asks whether you want to follow up.

Everything the assistant has done is listed under "Done for you" on [Today](/en/101/today/). If you don't want something, click "Undo". It won't start on its own again anything you've undone or answered with "Not needed".

:::tip[Not sure yet? Start with Careful]
Use it for a few days and see whether its suggestions are on target, then switch to "Proactive". When you do, the suggestions that have built up don't all start at once.
:::

### A different level for one agent

Under "Per agent", a [custom agent](/en/101/team-agents/) can either follow the main setting ("Same as above") or stay fixed on Careful or Proactive. This only covers that agent's own actions and the tasks handed to it.

## What it asks about at either level

- Sending mail and Teams messages;
- Rescheduling, answering, and deleting events;
- Running commands on this computer;
- Submitting on a web page;
- Handing content to an outside AI.

Autonomy doesn't change these. The only exceptions are ones you've opened up yourself elsewhere: a release rule you created, a tool you set to "No approval needed", or "Bypass permissions". See [Permissions and Approvals](/en/101/approvals/) for how those work. Sending a Teams message has no exceptions; it needs your confirmation every time.

## When the assistant comes to you

Set its hours under **Settings → Matters → "Proactive assistant"**:

| Setting | Default | What it controls |
|---|---|---|
| Work days | Monday to Friday | Briefs and daytime check-ins only happen on these days |
| Brief time | 08:30 | From this time on, the day's brief is prepared |
| Work hours | 09:00–18:00 | Check-ins and reminders only happen during these hours |
| Check-in interval | 150 minutes | How often, during work hours, it looks for anything that can't wait |
| Quiet hours | 22:00–08:00 | No proactive notifications, and new messages aren't gone through; can run past midnight |
| Daily notification limit | 6 | Anything beyond this goes into the next brief; 0 means no proactive notifications |

The **brief** is one notification at the start of your day: how many things need you, how many suggestions the assistant has, and what's due today. Click it to open [Today](/en/101/today/).

**Separate reminders** are kept for things that can't wait, such as news on a very important matter or a task due within two hours. Everything else is saved for the brief.

The time zone follows your system, so you don't need to change anything when you travel. If you want complete quiet for a while, turn on "Pause everything". It stops going through new messages and sends no briefs or reminders. Tasks you add yourself aren't affected.

## What it costs

When the assistant works on its own, it uses the model providers you set up, and they bill you for it. Three limits, all in US dollars, keep this in check:

- **Daily proactive budget**, 20 by default: covers going through new messages and making suggestions. Once it's used up, that stops for the day and the remaining messages wait until tomorrow. You still get your brief.
- **Limit per task**, 3 by default: a task you hand to the assistant stops once it has cost this much in total.
- **Daily task total**, 30 by default: once all of the day's tasks add up to this, no new ones start and no replies are written ahead.

The two task limits are counted separately from the daily proactive budget. The same page shows what you've spent today and over the last 7 days.

## FAQ

- **I haven't heard from the assistant. Is it working?** Check whether "Pause everything" is on, then whether today's budget has run out or the notification limit is 0. It also can't work while your computer is off or MailAgent isn't running.
- **Could it send mail on its own?** Not by default. A finished reply waits there until you press send.
- **If I switch to Careful, is what it already did reversed?** No. To take things back, go to "Done for you" on Today and undo them one by one.

---

> Learn more: [Permissions and Approvals](/en/101/approvals/) · [Matters](/en/101/matters/) · [Team and Custom Agents](/en/101/team-agents/)
