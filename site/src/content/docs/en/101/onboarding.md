---
title: In-App First-Time Setup
description: What each step of the setup wizard asks for the first time you open the App—mail source, environment check, Notion and mailbox, downloading mail, model access, and optional features—plus two settings worth a look once you're done.
---

The first time you open the desktop App, a step-by-step wizard starts. Most steps come with a recommended choice, so you can simply follow along. Optional steps can be skipped and filled in later under Settings.

:::note[The wizard is in Chinese for now]
The setup wizard is currently in Chinese only. On this page, each button and option is given in English, followed by the Chinese label you will see on screen. Once you're in the main window, the rest of the App is available in English.
:::

## Step 1: Choose a mail source

The mail source is where MailAgent reads and sends your mail.

- **macOS**: **AppleScript** is recommended. It uses the accounts you are already signed in to in Mail.app, with nothing else to configure, but it needs the system permissions in the next step. For a corporate Exchange / Microsoft 365 mailbox you can choose **DavMail** (marked Beta) instead; the App installs it for you and you sign in once with your work account.
- **Windows**: **Outlook on this computer** (Outlook（本机）) is recommended. It uses the classic Outlook you are already signed in to. The other option is also DavMail. The Windows version has no calendar yet, whichever you pick.

If you choose DavMail or Outlook, you need to tick a box confirming that you understand what it requires. For installing and signing in to DavMail, see [Connect Your Corporate Mailbox via DavMail](/en/101/davmail-setup/).

## Step 2: Check your environment

The wizard checks your system version, the components MailAgent runs on, and whether the data folder is writable.

If you chose AppleScript on macOS, it also checks two system permissions:

- **Full Disk Access** (完全磁盘访问): reads the mail data in Mail.app;
- **Automation · Control Mail.app** (自动化 · 控制 Mail.app): lets MailAgent mark mail as read, flag it, and draft replies. macOS shows a prompt the first time MailAgent controls Mail.app; click **OK**.

You don't have to grant them on the spot. Click "Skip for now, authorize later" (先跳过，稍后授权) to continue. After you grant a permission, click "Check again" (重新检测) to update its status.

## Step 3: Connect Notion and your mailbox

Fill in your mailbox first. With AppleScript, that's the account name in Mail.app and your email address; with Outlook, just your email address; with DavMail, this is where you [install it and sign in](/en/101/davmail-setup/).

Notion is optional:

:::note[Connecting Notion (recommended, not required)]
Click "Connect Notion" (连接 Notion) and approve access once in your browser. You can have the official template copied over at the same time, and the key and database IDs are filled in for you. You can also skip it. Without Notion, mail sync, search, AI classification, matters, contacts, and the library all still run on your computer; you just won't have a mirror in Notion.
:::

If you'd rather use a Notion integration you made yourself, you can enter its key and the two database IDs here by hand.

When you're done, click "Start sync" (开始同步). With DavMail, you are then asked which folders to sync. You can skip that too and change it later under **Settings → Accounts & Sync → "Folders"**.

## Step 4: Download your mail

The wizard shows live progress as it prepares the local database, downloads your mail, and (if you connected Notion) writes to Notion. Tens of thousands of messages can take anywhere from a few minutes to a few hours. There's no need to wait: click "Continue in the background" (转入后台并继续) to move on, and the download finishes by itself.

## Step 5: Connect a model provider (optional)

Pick a model provider for AI classification and chat. It can be an official API (Anthropic, OpenAI, DeepSeek, and so on) or your own OpenAI/Anthropic-compatible relay. Enter the API key and click "Save and test connection" (保存并测试连接).

You can skip this step and add, test, or switch providers any time under **Settings → Models & AI → "Model providers"**. You can keep several providers there and turn each one on or off as needed.

Keys are stored encrypted on your computer and are only ever sent to the provider you chose.

## Step 6: Turn on optional features

This step lists three optional features. Anything marked "Not configured" (未配置) is missing a key; you can turn it on now and add the key later in Settings:

- **Write to Notion** (写入 Notion): on by default if you connected Notion earlier.
- **AI email preprocessing** (AI 邮件预处理): classifies and summarizes each new email and suggests what to do with it. It needs a model provider.
- **Calendar sync** (日历同步): brings in the events from your work mailbox. It can only be turned on when you use DavMail.

Switches you change here take effect after you quit and reopen MailAgent. Finally, click "Enter the main window" (进入主窗口) and you're ready to go.

## Two more settings worth a look

These two aren't in the wizard. Both are under **Settings → Accounts & Sync**:

**"Mode"** (under "Writing and syncing back" on the "Notion integration" page) decides how far back mail has to be before it is kept only on your computer and not written to Notion. "Relative days" counts back from today and moves forward every day; "Fixed date" pins it to one day. It **does not affect local sync**: older mail is still downloaded to your computer, just not written to Notion.

**"Past mail"** (on the "Sync" page) fills in Inbox and Sent messages that are missing on your computer. Pick a start and an end date, at most 365 days apart. It works only with DavMail or with Outlook on Windows. Mail you already have is skipped. The mail it adds is classified by AI as usual, but no Feishu notifications are sent for it.

## Next up

- Get into the daily routine: **[Mail](/en/101/daily-inbox/)**.
- Decide how much the assistant may do on its own: **[A More Proactive Assistant](/en/101/autonomy/)**.
- Something went wrong during setup, such as a failed model connection test: **[Troubleshooting FAQ](/en/101/troubleshooting/)**.

---

> Learn more: [Models and Providers](/en/101/models/) · [Initial Sync (CLI)](/en/101/initial-sync/)
