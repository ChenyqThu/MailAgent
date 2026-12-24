---
title: On Your iPhone
description: Read your mail, calendar and Teams on an iPhone, reply, and keep the assistant working. Scan one code to connect to MailAgent on your computer. No domain or account needed.
---

MailAgent on iPhone connects to the copy running on your computer. Your mail, calendar, Teams and the assistant all stay there; the phone is for reading and replying when you're away from your desk.

It's a beta for now, installed through Apple's TestFlight.

## Before you start

- MailAgent 6.0.0 or later on your computer, either macOS (Apple silicon) or Windows.
- An iPhone running iOS 26 or later.
- The iPhone app is only available in Simplified Chinese for now. The button names below are given as they appear in the app.

## Install it

Scan this code with your iPhone's camera, or [open the install page](https://mailagent.chenge.ink/ios) on the iPhone itself:

<a href="https://mailagent.chenge.ink/ios"><img src="/ios-qr.svg" alt="Install code for mailagent.chenge.ink/ios" width="200" height="200" /></a>

1. If you don't have TestFlight, the page sends you to the App Store to get it first.
2. Go back to the install page, tap **Accept**, then **Install**.

To look around before connecting anything, tap 「看示例」 (See the demo). It uses made-up data.

## Connect it to your computer

1. On your computer, open **Settings → Phone** and click "Add a phone". A QR code appears.
2. Open MailAgent on the iPhone, tap 「扫 Mac 上的二维码」 (Scan the QR code on your Mac), and point it at the screen.
3. Both sides show the same six digits. If they match, allow the connection on your computer.

From then on the phone connects by itself. Each code works once and expires after 2 minutes.

If you can't scan, copy the pairing link on your computer, send it to the phone, copy it there, and tap 「粘贴配对链接」 (Paste pairing link).

## What you can do on the phone

- **Today**: decisions waiting for you, mail to answer, and what's next on your calendar.
- **Mail**: read, archive, flag, and mark as read.
- **Teams**: read chats and send messages, with 10 seconds to undo.
- **Calendar**: see each day's schedule.
- **Assistant**: ask it from any page, or pick up a chat you started on your computer.
- **Matters and tasks**: in the drawer on the left. You can add tasks and log progress.

Writing new mail, managing files, and most settings are still done on your computer.

:::caution[Your computer has to stay on]
Everything on the phone comes from your computer. If it's asleep, off, or offline, you can only see what you've already opened. On a Mac that's plugged in, you can keep it awake from **Settings → Phone**.
:::

## How the two connect

They try to connect directly first. If the network doesn't allow that, a relay server passes the data along. Either way, everything is encrypted between your phone and your computer, and the relay can't read it.

The default relay is run by MailAgent's developer. To use your own, enter its address under **Settings → Phone → Advanced**, then scan the code again on your phone. The [privacy policy](/en/privacy/#iphone-app) lists what the relay can and can't see.

## Disconnect a phone

On your computer, open **Settings → Phone** and disconnect it. It loses access right away, and deletes what it has stored the next time it's online. Do the same if you lose the phone.

## Common questions

- **The phone can't connect?** Check that your computer is on and online, and that MailAgent is running.
- **iOS asks about the local network?** If you allow it, the phone connects directly when both are on the same network, which is faster. It works without it too.
- **Does the beta expire?** Each TestFlight version works for 90 days. Turn on automatic updates in TestFlight to stay current.
- **The install page says the beta is full?** There's a limit on testers. Check back in a few days.
