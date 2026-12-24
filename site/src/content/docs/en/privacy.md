---
title: Privacy Policy
description: How MailAgent handles your email data, phone connection, Notion authorization information, and local configuration—a local-first architecture's data-handling notes.
---

:::note[Scope]
This page describes how the officially distributed desktop App (with its bundled backend), the iPhone app, and the accompanying relay server and Notion OAuth exchange proxy handle data. If you self-host the mail-sync backend from source, or use your own manually created Notion internal integration (bypassing one-click authorization), data handling is entirely under your own control—this page only describes the default behavior of the official distribution channel.
:::

## Local-first: email data is never uploaded to a developer-run server

MailAgent is a local-first desktop application. Email bodies, attachments, and AI classification results are stored in a local database (SQLite) on your own Mac, read and written directly by the App against the mail service you configure (Exchange / Microsoft 365 via DavMail, or macOS's built-in Mail.app). **There is no developer-operated server in this path**—your email content is never stored on any machine controlled by the MailAgent developer.

Content passes through the developer's server in one case only: you've connected the iPhone app, and the phone and computer can't reach each other directly. What passes through is encrypted, and the server can't decrypt it. See [iPhone app](#iphone-app).

## Optional features you opt into

The features below are off by default, or require you to supply your own credentials before they take effect. Only once you enable them does data get sent to the corresponding third-party service—and in every case it's **your own account, your own data**:

| Feature | Where data goes | Who controls it |
|---|---|---|
| Notion mirror sync | Your own Notion workspace | Your Notion account |
| AI classification / AI Chat | The LLM gateway you configure (an Anthropic-compatible API, or a Notion Custom Agent) | Your own API key |
| Feishu notifications | A Feishu app you set up yourself | Your own Feishu credentials |
| Runtime stats reporting (v5.1.0 and earlier) | Only active if you explicitly set `STATS_REPORT_URL`; reports aggregated runtime status (e.g. sync counts, health heartbeats), never email bodies or attachments | Your choice, unconfigured by default |

## iPhone app

The iPhone app has no account, analytics, or ads. The mail, calendar, Teams messages, and chats it shows all come from MailAgent on your own computer.

**Between your phone and computer**: they try to connect directly first, and fall back to a relay server. Content is encrypted all the way between the two, and only those two devices hold the keys.

| Relay server | |
|---|---|
| Who runs it | By default, `relay.chenge.ink`, a server run by MailAgent's developer. If it's unreachable, the public relay run by iroh, the connection library, is used temporarily. You can switch to your own under **Settings → Phone → Advanced** |
| What it can see | Both devices' IP addresses and public keys, connection times, and how much data is sent |
| What it can't see | The content of your mail, messages, events, attachments, and chats |
| What it keeps | It only passes content along and stores none of it |

**Stored on the phone**: content you've viewed recently is cached on the phone, encrypted by iOS, and unreadable while the phone is locked. The connection key is kept in the Keychain; it isn't backed up or synced to other devices. After you disconnect the phone on your computer, it deletes all of this the next time it's online.

**Camera**: only used to scan the pairing code. Images aren't saved or uploaded.

**AI features**: when you ask the assistant on your phone, MailAgent on your computer handles it and sends it to the model provider you've configured, the same as when you use it on the computer.

**When you install through TestFlight**: Apple shares crash reports, usage information, and any feedback or screenshots you choose to submit with the developer, for fixing problems.

## Notion OAuth authorization

"Connect Notion" is a one-click authorization entry point that replaces the manual steps of creating a Notion Integration and copying its Token. How it handles data:

- The authorization itself happens on Notion's own page—MailAgent never sees your Notion account credentials.
- Exchanging the authorization code for an Access Token goes through a **stateless proxy** deployed on a server operated by MailAgent—its sole purpose is to keep the integration secret (`client_secret`) out of the desktop App installer. This proxy **writes nothing to any database and never persists your Access Token**; its logs record only the request outcome, source IP, and timestamp, used for rate limiting and troubleshooting—the authorization code and the token itself never appear in logs.
- The Access Token you receive is stored only in your own Mac's local configuration file, the exact same way as a Token obtained by manually creating an Integration.
- MailAgent does not proactively refresh or extend this authorization—if you revoke MailAgent's access on the Notion side, sync will fail on its next call and the App will prompt you to reconnect.

## Your control

- **Revoke anytime**: go to Notion's **Settings → Connections** to revoke MailAgent's integration access at any time.
- **Remove the local configuration anytime**: the App's settings page offers "Remove connection from this device", which clears the locally stored Token, database IDs, and workspace information (this does not revoke access on the Notion side for you—do that via the previous step).
- **Disconnect a phone anytime**: each phone can be disconnected separately under **Settings → Phone**.
- **Turn off any feature anytime**: AI classification, Notion mirroring, Feishu notifications, etc. can each be disabled individually from the settings page; the corresponding data flow stops immediately.
- **No cloud data to delete**: your email database and configuration are on your own devices. The developer has no copy, so there's nothing to ask us to delete.

## Changes

This page is updated as features evolve; material changes will be noted in release notes.

## Contact

MailAgent is an open-source personal project. Questions or feedback are welcome via [GitHub Issues](https://github.com/ChenyqThu/MailAgent/issues).
