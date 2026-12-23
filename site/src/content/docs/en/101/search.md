---
title: Search
description: Search mail, Teams, matters, files, and people at once with ⌘K or the /search page—results in date order, jumping by month, related content, everyday phrases and field syntax, / commands, and AI answers.
---

Press `⌘K` to search mail, Teams messages, matters, Library files, and people all at once. The **body** of every email and the **text inside attachments** (PDF, Word, PowerPoint, Excel, plus scans and images through OCR) are indexed, so you can find a word that only appears in an attached PDF. Chinese works too.

## Getting started

Press `⌘K` and start typing. Results update as you go:

```
redis timeout
```

This finds anything that contains both "redis" and "timeout". When you type several words, all of them have to match.

Use the arrow keys to select a result. A preview shows on the right, and Return opens it. One click selects, a second click opens. In a narrow window there's no preview.

The `⌘K` panel and the `/search` page are the same search. If you want to open several results in a row, click "Open in a tab" to the right of the search box. Your search moves into a tab, and you can keep going back to it after opening a result.

## Reading the results

All types come in one list:

- **Best matches**: up to 3 at the top, based on where your words matched and how recent it is. If there are only a few results, this part isn't shown.
- **By date**: everything else, newest first, grouped by month. Messages from the same thread share one row, which you can expand to see each match.
- **Month markers**: the marks along the right edge of the list stand for months; click one to jump there. When the results cover a long time, the marks are by quarter.
- **Type tabs**: "All", "Mail", "Teams", "Matters", "Files", and "People" above the list, each with a count. Click, or press `Tab` to switch. Types with no results aren't shown.
- **Mail that only matches inside an attachment**: folded away by default. The end of the list says how many there are; click to merge them into the list by date.

**Related content** gets its own group: mail and files that don't contain your words but are about the same thing. It appears below the preview on the right, with the full set under the "Similar" tab, so it never mixes into the main list. If nothing contains your words, the related results are listed directly, with a note saying so. For this group to work, you first need to download the semantic model in Settings.

Files can only be searched in the macOS desktop App.

## Using everyday phrases for dates

Common English date phrases are turned into conditions, so there's no syntax to remember:

| Phrase | Example |
|---|---|
| A day | `today`, `yesterday` |
| A week or month | `this week`, `last week`, `this month`, `last month` |
| The last few days | `quote last 7 days` |

Put the phrase at the start, or leave a space in front of it. For anything else, such as a particular month, a sender, or mail with attachments, use the fields in the next section.

Chinese phrases work as well, even with the App in English, and they cover more: months and dates (`报价 9月`, `报价 2026年3月`), senders (`来自张三 合同`), and attachments (`合同 有附件`). "9月" means the most recent September that has already begun.

Recognized conditions appear to the right of the search box, with the actual dates spelled out. Click one to remove it. To search for the words "last week" themselves, put them in quotes.

## Gmail-style fields

When you need to be more precise, narrow things down with `field:value`, as in Gmail:

| Field | Meaning | Example |
|---|---|---|
| `from:` | Sender (address or name) | `from:alice` |
| `to:` / `cc:` | Recipient / CC | `to:bob` |
| `subject:` | Subject contains | `subject:"weekly report"` |
| `mailbox:` / `in:` | A specific mailbox | `in:inbox` |
| `is:` | Status | `is:unread`, `is:flagged`, `is:read` |
| `has:attachment` | Has attachments | `has:attachment` |
| `attachment:` | An attachment's text or file name contains the word | `attachment:contract` |
| `filename:` | An attachment's file name contains the word | `filename:roadmap` |
| `priority:` | AI priority | `priority:urgent`, `priority:important` |
| `after:` / `before:` | Date range | `after:2026-06-01` |
| `date:` | One day | `date:2026-06-01` |
| `newer_than:` / `older_than:` | Relative time | `newer_than:7d` (the last 7 days) |

A few practical rules:

- Field names are **not case-sensitive** (`From:` is the same as `from:`).
- If a value contains a space, put it in quotes: `from:"Nora Pike"`, `subject:"weekly report"`.
- Put several conditions side by side and all of them have to match: `from:alice subject:report is:unread`.
- `mailbox:` accepts `inbox`, `sent`, `archive`, and `drafts`.
- `priority:` accepts `urgent`, `important`, `normal`, and `low`. `priority:urgent` finds the mail marked "Critical" in the App.
- Date conditions work for mail, Teams, matters, and files, and `from:` works for mail and Teams. The other fields only apply to mail, so using one limits the results to mail.
- `has:attachment` (is there an attachment?) and `attachment:` (is this word in an attachment?) are different things, and you can combine them with others: `from:bob attachment:contract`.

## Excluding, and "or"

- Put `-` in front of a field or word to **exclude** it: `-from:noreply`, `-report`, `-is:read`.
- Use `OR`, in capitals, for "or": `from:alice OR from:bob`.

## Putting it together

```
from:alice subject:report is:unread after:2026-06-01 has:attachment -from:noreply product review
```

That's mail from June 1 onwards that is unread, has an attachment, comes from alice but not from noreply, has "report" in the subject, and is about "product review".

More examples:

| Search | What it finds |
|---|---|
| `from:alice report` | Mail from alice that contains "report" |
| `subject:"weekly report" -from:noreply` | That phrase in the subject, not sent by noreply |
| `product review has:attachment newer_than:7d` | Mail from the last 7 days with an attachment, about "product review" |
| `in:inbox is:flagged priority:urgent` | Flagged mail in your inbox that the AI marked Critical |
| `filename:v2 is:unread` | Unread mail with "v2" in an attachment's file name |
| `redis OR timeout -is:read` | Unread mail that contains redis or timeout |

## Partial words and Chinese

You can search part of a word: `firmwar` finds "firmware". Chinese mail can be searched with Chinese words, including fragments, and matches are highlighted the same way. Dates follow your local time zone: `after:2026-06-01` starts at midnight on June 1 where you are, and `before:2026-06-01` **includes** all of that day.

:::tip[Can't find something?]
- Text inside attachments has to be extracted before you can search it. For older mail this happens gradually, so right after your first sync some of it may not be indexed yet. OCR for scans and images, and extraction from old Office formats (`.doc` / `.ppt` / `.xls`), are **macOS only**.
- A field it doesn't recognize is treated as an ordinary word. A condition whose value can't be understood is ignored, and a note above the results says which one.
- If the body of an email isn't on your computer yet, you can still find it by subject and sender.
- If one type couldn't be searched, a note above the results says which, and the other types show as usual.
:::

## Ask AI

When you want an answer rather than a list of emails, type your question (for example, "What did Alice's review conclude last week?") and press `⌘↩`, or click "Ask AI" at the bottom of the panel. When nothing contains your words, the list also offers "Have AI read your mail and answer this".

The answer appears under its own "AI answer" tab, with the conclusion and its sources. The sources are real emails it found, and you can preview and open them like any other result. The other tabs aren't affected. Changing your search or clicking "Stop" interrupts the answer.

Ask AI needs a model provider set up in Settings, and works only in the desktop App.

## Commands with /

Start with `/` to list every command, then type a few letters to narrow it down, such as `/compose` or `/new matter`. If you're using a Chinese input method, `、` and `／` do the same thing.

There are commands for:

- Acting on the current page or the current email
- Acting on the emails from your last search, such as marking them read
- Going to a page or mailbox
- Opening a particular setting

In a normal search, if what you type matches the beginning of "Compose", "New matter", "New tab", or the name of a place to go, that command appears at the top of the list. Press Return to run it.

## Small conveniences

- **Recent searches**: when you first open search, your recent ones are listed under the box; click to run one again. A search is only remembered if you opened a result, asked the AI, or moved it into a tab.
- **Recently opened**: the emails, matters, and AI chats you looked at lately are listed there too.
- **Saved searches**: after a search, type `/save search`. From then on, type `/` and its name to use it again.

## Next up

- Want to keep asking about the emails you found, or have the AI work across several of them? See **[AI Chat](/en/101/ai-chat/)**.
- For shortcuts to use while handling mail, see **[Mail](/en/101/daily-inbox/)**.

---

> Learn more, including the full query syntax, column-level and attachment search, and how dates are read: [Search DSL](/agent/search-dsl/)
