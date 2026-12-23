---
title: Reports
description: Report agents write a structured review of your mail and matters on a schedule. Statistics are computed by code, every email links back to the original, and each run is recorded in full on the Team page.
---

Report agents boil down what came in, what's been handled, what still needs you, and how your matters are moving into something you can read straight through. They run on their own, so you don't have to dig back through your inbox. A report can cover a day, a week, or a month.

## What's in a report

A report usually has four parts:

1. **Overview**: a short paragraph on the period as a whole;
2. **Statistics**: total mail, unread, waiting for you, replied, sent, and handled by AI;
3. **Details by group**: what needs your attention (you still have to deal with it yourself), what AI has handled (already classified or drafted), and FYI (good to know);
4. **Matters**: how the matters you're following moved during this time.

Each email is a clickable line that opens the email itself. If you use the Notion mirror, you can also jump to its page in Notion.

:::note[Reports are written in Chinese for now]
The headings, statistics, and text of a report are currently in Chinese, even with the App in English.
:::

:::tip[The numbers don't come from the model]
Every statistic, link, and email reference is worked out by code from your actual data and then filled in. The AI only writes the prose, such as the overview and comments. If the model gives an email ID of its own, it's checked, and made-up ones are thrown out before they reach the report.
:::

## Daily, weekly, and monthly

| Period | What it covers | Focus |
|---|---|---|
| **Daily** | The past 24 hours | Individual emails, sorted into needs attention / handled / FYI |
| **Weekly** | The past 7 days | Trends and progress across projects |
| **Monthly** | The past 30 days | A high-level review with trend charts |

## Where to read them

Reports have their own page in the left navigation. The second column lists them; select one to read it.

Each report also corresponds to one run on the Team page. Find the agent there (the daily report is listed as 邮件日报, the weekly one as 邮件周报) and you'll see the run in its timeline. The run is a complete conversation: what triggered it, its thinking, the tools it used, and the result, in order. If it produced a report, you can expand the full text right there. It's collapsed by default and loads when you open it.

## Schedule

You set the schedule from menus, with no cron expressions to remember: what time each day, or which weekdays and what time. The App repeats your choice back in a sentence, such as "every 2 weeks on Tuesday and Thursday at 9:00 AM", and lists the next 5 actual run times. If the App was closed at the scheduled time, it catches up once when you open it again that day.

## Turning them on

Reports are off by default. On the Team page there are two, one daily and one weekly. Select one, open its settings, turn it on, and save. From then on it runs on schedule.

If you want a monthly report, ask the main agent in [AI Chat](/en/101/ai-chat/) to switch one of the two to monthly, and approve the change. The period can't be changed on the settings page. Once switched, that agent no longer produces its daily or weekly report.

The first time you turn on a report, restart the background service once so that scheduled runs can begin. You won't need to restart for later ones: as long as at least one report is on, the service is running. To keep it running all the time, turn on "Keep report service running" in the same settings.

To see a result right away, click "Run now" instead of waiting for the next scheduled time.

## Reports and the knowledge base

If you've turned on the knowledge base (KOS), a report can look things up in it to add background on a project, a sender, or a company. This is optional; reports work fine without it.

## FAQ

- **I turned it on, but there's nothing the next day.** Check on the Team page that the report is on. If it's your first one, check that you've restarted the background service. To test it right away, use "Run now".
- **What if there was no important mail that day?** The report simply says there's nothing that needs your attention. That's normal.
- **Want to change the wording?** Edit the prompt in that agent's settings on the Team page. It applies from the next report.
