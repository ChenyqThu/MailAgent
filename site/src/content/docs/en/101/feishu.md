---
title: Feishu
description: Two separate things—chatting with the AI in a Feishu direct message, and getting important mail and service alerts pushed to Feishu. Each uses its own Feishu app and credentials, and neither affects the other.
---

If you work in Feishu (the Chinese edition of Lark), MailAgent gives you two separate ways to use it: an AI assistant you can talk to, and notifications for important mail and service problems. They use two different Feishu apps with two sets of credentials, and turning one on doesn't affect the other.

:::note[What you see in Feishu is in Chinese]
The cards, buttons, and system messages MailAgent sends to Feishu are currently in Chinese only. This page gives their Chinese labels in parentheses.
:::

## Chatting in Feishu

In a Feishu direct message, you can keep talking to the same assistant you use in MailAgent on your desktop, with the same memory and the same personality. It uses Feishu's long-lived connection, so your computer doesn't need a public address or any kind of tunnel.

**Direct messages only, no groups.** Group messages are ignored completely, neither answered nor recorded.

**Each topic is its own chat.** Every new topic in Feishu starts a new chat and doesn't take over one you have open on your desktop. Feishu chats also show up in your list of chats on the desktop, marked "From Feishu".

**Three commands:**

| Command | What it does |
|---|---|
| `/new` | End the current topic; your next message starts a new chat |
| `/stop` | Interrupt the answer in progress |
| `/model`, `/model <name>`, `/model reset` | See the available models; switch the model for this Feishu chat from now on; go back to the default |

**What it can do is one notch tighter**, because someone getting into your Feishu account shouldn't mean they've gotten into your computer:

- Tools that only read (looking up mail and calendar, searching, reading reports) run without approval.
- Tools that write (sending mail, saving drafts, flagging, changing your calendar) need you to approve on a Feishu card every time, and never go on any list that skips approval.
- Tools from [connectors](/en/101/connectors/) are all available, under the same rule: reading runs, writing asks. Cards for destructive actions carry a red warning.
- Web access is off by default and has to be turned on in Settings. Even then, it needs approval every time.
- Running commands on your computer, reading or writing files, and changing settings or skills aren't offered in Feishu at all. The model can't see those tools.

Anything that needs approval arrives in Feishu as a card with buttons; tap once to let it through. An expired card, or a second tap, won't run it again.

### Setting it up

1. In the Feishu developer console, create a **separate** custom app for your organization (don't reuse the one that sends notifications). Turn on its bot capability and add two permissions: `im:message.p2p_msg` (receive direct messages; needs approval from your organization's admin) and `im:message` (send and update messages).
2. "Event subscription" (事件订阅) and "Callback subscription" (回调订阅) are two separate tabs. Choose the long-lived connection (长连接) on both; if you only set up one, the buttons on cards won't do anything.
3. When you save that subscription setting, MailAgent has to be running and connected to Feishu, or Feishu's check fails.
4. Go to **Settings → Models & AI → "Feishu chat"**, enter the App ID and App Secret under "App credentials", click "Save credentials", then click "Restart now" in the banner at the top.

One more step after that, because the bot only listens to the one account that has been paired:

```bash
mailagent im pair            # or click "Generate pairing code" under "Feishu chat"
```

You get a 6-digit code that's valid for 10 minutes. Send just that number to the bot. Once paired, only that Feishu account can chat with it; everyone else is refused. To move to a different account, click "Switch Feishu account" to get a new code and send it to the bot from the new account. Until the new code is used, the original account stays paired.

:::note[Not the same as the notification bot]
The credentials here are only for chat. Notifications for important mail use another, completely separate app, described below. Neither affects the other.
:::

### FAQ

- **No reply to my messages?** Check the connection status on the settings page first. If the desktop App and a `mail-sync` process under `pm2` are both running, they compete for messages; stop the `pm2` one while you use the App.
- **Card buttons don't do anything?** Most likely the long-lived connection wasn't chosen on the "Callback subscription" (回调订阅) tab.
- **It says it can't reach the AI engine?** The AI service runs inside the desktop App, so the App has to be running.

## Important mail and service alerts

Besides chat, MailAgent can push **important mail** to Feishu and send you an alert when the service has a problem. This uses a different Feishu app bot and is completely separate from the chat above.

### What you receive

When the AI marks an incoming email as **Critical or Important** and it needs something from you (a reply, a decision, a follow-up), Feishu gets a card with the subject, the sender, an AI summary, the priority, and a few buttons:

| Button | What it does |
|---|---|
| Open email (打开邮件) | Opens the email's page in Notion (needs the Notion mirror) |
| Improve reply (优化回复) | Has the AI look through the thread again and write a reply that fits the context better, for you to confirm |
| Create draft (创建草稿) | Creates a reply draft in your mailbox from the AI's existing suggestion |
| Done (已完成) | Marks the email as dealt with |

"Create draft" only appears if the email already has a suggested reply.

:::caution[Three of the buttons need a callback service you run yourself]
When you tap "Improve reply", "Create draft", or "Done", Feishu sends the action to a callback service you've set up, which passes it on to MailAgent on your computer. The desktop App doesn't include that service; see [Webhook / Redis integration](/agent/webhook-redis/) for how to run one. Without it, cards still arrive, but only "Open email" works; reply and deal with the email in MailAgent instead.
:::

Drafts created this way are saved in your mail account, so you can keep editing and send them from your phone or the web. If you use the Notion mirror, the email's status there moves along like this (from not processed, to reviewed by AI, synced, draft created, and done):

```
未处理 → AI Reviewed → 已同步 → 草稿已创建 → 已完成
```

### Service alerts (optional)

MailAgent can also send an alert to Feishu when the service runs into trouble, such as sync failing several times in a row or a lot of mail landing in the dead-letter queue. It has its own switch, and saves you from watching the logs.

### Setting it up

Both are under **Settings → Notifications & Resident → "Feishu"**.

**Important mail**:

1. In the Feishu developer console, create **another** custom app for your organization, separate from the one for chat. Get its App ID and App Secret, and look up the Chat ID of the group or person who should receive the messages.
2. Fill in all three under "Feishu app bot" and turn on "Push important mail to Feishu".

**Service alerts**:

1. Add a custom bot to a Feishu group and copy its webhook address. If the bot has signature verification (签名校验) turned on, copy the signing secret too.
2. Fill them in under "Feishu alert bot", turn on "Send errors to a Feishu group", and choose the alert levels.

When you're done, click "Restart now" in the banner at the top. Changes take effect once the background service has restarted.

:::note[Off by default]
Both switches are off by default. Nothing is sent until you turn them on and fill in the credentials.
:::

### FAQ

- **It's on, but nothing arrives?** Check that all the credentials are filled in and that you've restarted the background service. Then check that the email really was marked Critical or Important; ordinary mail isn't pushed. Mail in custom folders isn't pushed by default either; turn on "Notify" for that folder under **Settings → Accounts & Sync → "Folders"**.
- **No "Create draft" button on the card?** That email doesn't have a suggested reply yet. Write the reply in MailAgent instead.
- **Want to turn it off?** Turn off the switch on the same page, then restart the background service.

---

> Learn more: [Webhook / Redis integration](/agent/webhook-redis/) · [Command reference](/agent/commands/)
