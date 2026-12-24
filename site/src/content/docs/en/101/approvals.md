---
title: Permissions and Approvals
description: Every tool has its own level—No approval needed, Needs approval, or Disabled. Sending mail, running commands, installing skills, and changing agents can't be set to skip approval. Rules can also decide which outward-facing actions are off limits, ask first, or go ahead.
---

MailAgent lets AI act for you, but every action goes through a check first: can this tool just run, or should it ask you? You set this for each tool, not with one all-or-nothing switch.

This page is about approvals while you're chatting with the assistant. How far the assistant may go by itself in the background, when new mail comes in, is a separate setting called "Autonomy"; see [A More Proactive Assistant](/en/101/autonomy/).

## Three levels for each tool

**Settings → Tools & MCP → "Built-in tools"** puts every tool at one of three levels:

- **No approval needed**: the AI uses it without showing a card.
- **Needs approval**: an approval card comes up before each use and waits for you.
- **Disabled**: the AI can't see the tool; the model doesn't even know it exists.

Tools are sorted into twelve groups by purpose: Email actions, Drafts, Web, Calendar, Matters, Contacts, Identity & skills, Skill management, Agent config, Local files & commands, Outbound, and Library. You can change a whole group at once: "Set all to No approval needed", "Set all to Needs approval", "All disabled", or "All back to default". "Reset all built-in tools" puts everything you've changed back to its default.

The defaults already follow risk. Frequent, reversible actions such as writing and updating drafts, flagging, archiving, pinning, and resyncing don't need approval. Rescheduling, responding to invites, deleting events, and reading or writing files on your computer do, though you can change that yourself. To open up the common reversible actions in one go, use "No-approval preset for edits", which sets 15 tools for drafts, web access, file reading and writing, and so on to "No approval needed".

:::note[Only for chats you're part of]
These levels only apply when you're chatting with the assistant in the App. Custom agents running in the background go by "Autonomy" and their own approval rules, and Feishu chat follows a fixed rule (reading never needs approval, writing always does). Changing the levels here doesn't affect either of them.
:::

## Actions that always need approval

For a few kinds of actions, the level is fixed at "Needs approval" and can't be changed above. This describes the default "Manual" mode; what "Bypass permissions" does is covered below.

- **Sending email**: asks every time by default. It's only skipped in cases you've opened up yourself: every recipient (including CC and BCC) is on your "Send whitelist", or the email matches a release rule you created under "Approvals & rules".
- **Sending Teams messages**: you confirm on the card every time, even with "Bypass permissions" on.
- **Running commands on your computer**: only skips approval when it matches the allowlist in a custom agent's automation policy; otherwise a card always comes up.
- **Installing skills**: both the download and the install need your confirmation. Scripts in a draft skill are never run, whatever the settings.
- **Creating and editing custom agents**: this includes asking the assistant in a chat to make or change one for you. The approval card shows what's different before and after.

## Approvals & rules

**Settings → Models & AI → "Approvals & rules"** sets the rules for a few kinds of outward-facing actions: sending mail to internal or external recipients, sending Teams messages, replying to meeting invitations, changing meeting times, deleting meetings, handing off to the Notion assistant, and submitting on a web page. Each can be set to "Do not do it" or "Ask me first". Only the two kinds of sending mail can also be let through, with "Do it without asking" or "Usually do not ask".

Only you can create rules, here or on an approval card. The assistant can't add or change them. Mail let through by a rule waits a while before it goes out (60 seconds by default), and you can take it back during that time.

When a case is uncertain, you're still asked even if a rule would let it through. For example:

- A recipient is an outside address you've never written to;
- The subject or body contains sensitive words, or there's a BCC;
- The assistant has read emails, Teams messages, web pages, or files in this chat;
- 10 emails have already been let through within an hour.

When you approve an email, the card may also offer "Do not ask again for the same recipients in this conversation for 4 hours". It only applies to that one chat and stops applying when you restart the App.

## Permission mode

At the bottom left of the message box you can switch how strict things are overall:

- **Manual** (default): the level of each tool, as set above, decides whether a card comes up.
- **Bypass permissions**: everything except sending Teams messages runs without asking, including actually sending mail, running commands on your computer, installing skills, and changing your calendar. "Ask me first" under "Approvals & rules" doesn't apply either. Switching to this mode takes an extra confirmation and affects every chat from then on, so choose it with care.

## What's on an approval card, and how to respond

The card shows exactly what's about to happen. For an email reply, the recipients and text come from the actual message the server will send, not from the model's description of it. You can:

- **Approve**: carry it out as shown.
- **Edit parameters**: only the fields marked on the card can be changed; the rest are locked by the server. After you edit and approve, the edited version is what runs.
- **Reject**: you can add a line saying why, or what you'd like instead. It goes back to the AI so it knows what it got wrong.

The card also has a "Remember: stop asking about this kind of action" option. Tick it and that tool is set to "No approval needed", so it stops asking in your chats with the assistant. Agents running in the background aren't affected. To change it back, go to **Settings → Tools & MCP → "Built-in tools"**.

## Approvals expire

An approval card doesn't wait forever. Actions that send something out, such as email, expire after 2 hours; everything else after 24 hours. After that the approval is clearly marked as expired, and won't quietly run if you happen to click it later.

## Where approvals show up

- **In the chat**: the most common place. Switching chats or closing the panel doesn't lose a pending card; it's still there when you come back.
- **Today**: "Needs me" lists actions waiting for your approval. Click "Open approval card" to read the details in the chat before you approve or reject.
- **Notification center**: the panel under the bell icon keeps pending approvals too.
- **Feishu**: when you're chatting with the assistant in Feishu, anything that needs approval is sent to that same direct message as a card with buttons, so you can approve it without opening the App.

---

> Learn more: [A More Proactive Assistant](/en/101/autonomy/) · [Team and Custom Agents](/en/101/team-agents/)
