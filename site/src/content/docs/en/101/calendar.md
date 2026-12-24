---
title: Calendar and Meeting Invites
description: One calendar for your mailbox events, matter deadlines, and agent schedules, each of which you can show or hide. Drag to reschedule or resize (15-minute steps, 8 seconds to undo), see time conflicts, and accept or decline invites. macOS only.
---

MailAgent's calendar puts three kinds of events in one view: your **mailbox** calendar (events in Outlook / Exchange, including invites that arrive by email), your **matters** (due dates and scheduled action items from [Matters](/en/101/matters/)), and your **agents** (scheduled runs of custom agents and reports). You can show or hide each one, so if you don't want to see matter deadlines, just turn them off.

:::note[There's no calendar on Windows]
The Windows version doesn't have "Calendar" in the left navigation, whether your mailbox is connected through classic Outlook or DavMail. Please keep using Outlook to see your schedule.
:::

## Meeting invites are picked up automatically

This works out of the box, with nothing to set up. When an email carries an iCalendar (.ics) invite, MailAgent reads it, creates the event in your calendar, and links the event to the email.

Open the event and you'll see the time, place, organizer, and attendees. Click the meeting link to open Teams or Zoom in your browser, or "Related email" to go back to the invite.

## Syncing your whole calendar (optional)

Invites alone won't show you meetings created directly in Outlook, or shared calendars. To see everything on your Outlook calendar, turn on CalDAV sync. You can do that in [first-time setup](/en/101/onboarding/), or later in the "Calendar sync" section under **Settings → Accounts & Sync → "Sync"**. Once it's on, the App checks for changes about every 60 seconds. By default it covers the past 30 days and the next 180, which is plenty for everyday use.

:::note[Changes can take up to an hour]
Because of a technical limit in DavMail, MailAgent can't always tell right away that your calendar has changed. In the worst case, something you edit in Outlook takes about an hour to show up. If you can't wait, click "Sync" in the toolbar.
:::

This sync isn't available when your mail source is Mail.app; the calendar then only has meetings recognized from email invites. If you installed DavMail yourself and it still uses EWS, calendar sync may already have stopped working, because EWS is blocked by default from 2026-10-01. Switch to the "Built-in DavMail", which uses Microsoft Graph; see [Connect Your Corporate Mailbox via DavMail](/en/101/davmail-setup/).

## Views

Switch views on the right side of the toolbar:

| View | What it shows |
|---|---|
| Day | A 24-hour timeline for one day |
| Week (default) | 7 columns × 24 hours, for the shape of your week |
| Month | The whole month, one row per week, with multi-day events as stacked bars |
| Agenda | The next 14 days as a compact list grouped by day |
| Recurring meetings | The repeating meetings from the recent period; you can write each one to your Notion calendar |

In the middle of the toolbar, `←` and `→` move through dates and `T` goes back to today. On the right are the "Sync" button and the time of the last sync.

### What event styles mean

Status is shown by shape, not just by how faded an event looks. There's a legend in the toolbar:

| Status | How it looks |
|---|---|
| Accepted / confirmed | Normal |
| Tentative | Striped fill |
| Needs action | Outlined |
| Declined | Strikethrough + gray |
| Cancelled | Strikethrough + dimmed |

## Drag to reschedule or resize

In Week or Day view, drag an event to move it, or drag its top or bottom edge to change how long it lasts. Dragging starts after 4px, so you won't move things by accident, and snaps to 15-minute steps. Press `Escape` while dragging to put it back. After you let go, you have **8 seconds to undo**. If you click "Undo" in that time, nothing is sent to the server at all; only after 8 seconds is the change written back to Exchange over CalDAV.

## Time conflicts

When two mailbox events overlap, they're marked. You'll see "Time conflict" in Day view, Week view, Agenda, and the event details.

## Accepting, declining, creating, and editing meetings

Click any event to open its details on the right. From there you can:

- **Respond to an invite**: click "Accept", "Tentative", or "Decline". MailAgent sends the organizer a standard meeting response (iTIP REPLY) 8 seconds later. You can undo it within those 8 seconds, but not after it's sent. For a recurring meeting, choose "This occurrence only" or "Entire series".
- **Edit** or **delete** a meeting you organized (for meetings other people organized, you can only change your own response). Deleting also gives you 8 seconds to undo.
- Click the **meeting link** to open Teams or Zoom in your browser, or **"Related email"** to jump back to the invite.

"New event" in the toolbar creates a meeting from scratch. The attendee field suggests people from your contacts.

## Keyboard shortcuts

| Shortcut | What it does |
|---|---|
| `G` then `D` / `W` / `M` / `A` / `R` | Switch to Day / Week / Month / Agenda / Recurring meetings |
| `T` | Back to today |
| `←` `→` | Move through dates |
| `⌘R` | Sync |
| `N` | New event |
| `J` / `K` | Next / previous event |
| `Enter` | Open the selected event |
| `Esc` | Close the details |
| `?` | See all shortcuts |

## Does it go to Notion? (optional)

Events are stored in MailAgent's local database first. If you've turned on the Notion mirror, they're synced to your Notion calendar database as well.

## FAQ

- **I changed a meeting in Outlook, but MailAgent hasn't updated.** It can take up to about an hour. Click "Sync" to pull it right away.
- **I accepted an invite in MailAgent, but Outlook still says I haven't responded.** This is a known limitation. MailAgent only emails your response to the organizer, who receives it as usual. It doesn't change the response status on your own copy in Exchange, because DavMail would then send a second response for you. So Outlook and OWA still show the meeting as not responded, and after the next sync MailAgent goes back to "Needs action" too. If you need both to match, accept it once more in Outlook.
- **The sync button is gray, or shows an error.** Most likely the DavMail connection has a problem; see [Troubleshooting](/en/101/troubleshooting/).
- **A meeting I'm looking for isn't there.** By default only the past 30 days and the next 180 are synced. You can change "Days in the past" and "Days in the future" in the "Calendar sync" section under **Settings → Accounts & Sync → "Sync"**.

> Learn more: for working with the calendar from the command line, see the [command reference](/agent/commands/).
