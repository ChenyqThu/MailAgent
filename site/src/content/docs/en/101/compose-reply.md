---
title: Writing, Replying, and Forwarding
description: Write new mail, reply, and forward from one panel, with recipients suggested from your contacts, a rich text editor with tables and line height, drag-and-drop attachments, AI-drafted replies, and drafts saved on your computer first.
---

Writing a new email, replying to one, forwarding one: they all use the same compose panel. This page covers how to open it, what's in it, and where your drafts end up.

## At a glance

| What you want to do | How |
|---|---|
| Write a new email | `⌘N`, or "Compose" at the top of the mail list |
| Reply to the sender only | "Reply" in the open email |
| Reply to everyone, including CC | Click the arrow next to "Reply" and choose "Reply all" |
| Forward to someone | Click the arrow, choose "Forward", and fill in the recipients |
| Have the AI draft it | Open the compose panel; if the AI has processed this email, its suggested reply is already in the body |
| Send it | Click "Send"; you have 10 seconds to undo |

## Where the AI draft comes from

MailAgent writes a suggested reply for each email it has processed and keeps it in the local database. When you click "Reply", the panel opens with that suggestion already in the body, **including any edits you made earlier**. Open the same email's reply again and you pick up where you left off instead of getting a fresh draft. If an email has no suggestion (it hasn't been processed yet, or it's just a notification), the panel still opens with an empty body for you to write in.

Edit as you see fit. What the AI gives you is a first draft, so read it through before you send it.

## Reply, reply all, forward

| Mode | Recipients | When to use it |
|---|---|---|
| **Reply** | The original sender only | Only that one person needs your answer |
| **Reply all** | The original sender plus everyone in To and CC (minus you) | Everyone in the discussion should see it |
| **Forward** | Whoever you fill in | Passing the email to someone who wasn't on it |

"Reply" and "Reply all" quote the original automatically, so the whole exchange stays in view. "Forward" puts the original email in the body; add a line above it to explain.

:::tip[Adding someone along the way]
Even with "Reply" or "Reply all", you can add more recipients or CCs in the compose panel. The ones filled in automatically stay as they are.
:::

## Recipients and suggestions from your contacts

Each recipient appears as a small tag. As you type, names and organizations are suggested from your [contacts](/en/101/contacts/). People you've renamed or merged show up under the name you gave them, and people who are only in your contacts, such as someone inferred from an org chart, can be found even if you've never written to each other. You can still type in any address that isn't in your contacts. Paste several addresses and they're split into separate tags.

## The rich text editor

The toolbar has headings (Paragraph, Heading 1–3), font and size, bold / italic / underline / strikethrough, text color and highlight, numbered and bullet lists, blockquotes, code blocks, links, inline code, dividers, tables (insert, add or remove rows and columns, merge or split cells), @-mentions of contacts, and undo / redo. You can also type `/` in the body to insert common blocks.

- **Line height**: the line height you choose is written into the email itself, so the recipient sees the same spacing you do. Set the default with "Compose line height" under **Settings → General & Appearance → "Message text"**.
- **Links**: select some text and paste a URL, and the text becomes a link.
- **Images**: paste an image from the clipboard or drag it in, and it goes where your cursor is. If an image is over the size limit, you're asked to send it as an attachment instead.

## Attachments

Click "Attach" in the toolbar, or drag files into the compose panel. When you forward an email, its attachments come along automatically, and you can remove any of them before sending.

## Drafts are saved on your computer first

When you save, or autosave kicks in, the draft is stored on your computer right away. Writing it to your mailbox's Drafts folder happens afterwards in the background, so you never wait on the network. Closing the panel doesn't lose anything either: clicking × saves a draft first. If you don't want it, click "Discard"; you have 8 seconds to undo that.

Where the draft goes from there depends on your mail source:

- **DavMail**: the draft is written to the Exchange Drafts folder over IMAP and sent over SMTP. Drafts in an Exchange account sync to Outlook, so you'll see them on your phone and in Outlook on the web.
- **Outlook (this computer), on Windows**: mail goes in and out directly through the Outlook installed on your computer, without DavMail in between.

:::caution[About filing sent mail automatically]
Whether mail you send is filed into Sent automatically is controlled by a switch that is off by default. If something you sent doesn't show up in "Outbox" (the folder for sent mail), that switch is most likely off. That's expected; the email wasn't lost.
:::

:::note[If you run your own DavMail]
The "Built-in DavMail" under **Settings → Accounts & Sync → "Mail account & connection"** uses Microsoft Graph, so the EWS shutdown doesn't affect it. A DavMail you installed yourself that still uses EWS is affected: EWS is blocked by default from **2026-10-01** and retired completely on 2027-04-01. To switch, see [Connect Your Corporate Mailbox via DavMail](/en/101/davmail-setup/).
:::

## FAQ

- **The draft's body is empty, or the recipients are wrong?** Something in your mail source settings is probably off. Check them in Settings first, or see [Troubleshooting](/en/101/troubleshooting/).
- **Changed your mind about a reply you just started?** Click "Discard" in the compose panel.
- **Not happy with the AI draft?** It's a first pass based on the email and its thread. Use it as a starting point and edit before you send. Your changes are remembered for the next time you open a reply to that email.
