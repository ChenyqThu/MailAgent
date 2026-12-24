---
title: Remote Web App
description: When you're away from your Mac, use a browser to reach the same mailbox, Today, and reports. Nothing is copied to the cloud; what you see comes live from your own computer. Features that depend on local files, like the Library, aren't included. You set it up yourself with the local API, a reverse tunnel, and access control.
---

The desktop App only works on the Mac it's installed on. The remote web app lets you read mail, search, and work through Today in a browser when you're away from it. Your mail isn't copied to the cloud: what you see in the browser comes live from your own computer, which has to stay on.

## How it differs from the desktop App

The remote web app goes over the network, so some things are slower than on your own computer, and a few have been left out on purpose:

| Feature | Desktop App | Remote web app |
|---|---|---|
| Mail list, reading, search | Instant | A little slower, but works |
| Flagging, archiving, resyncing | Instant | Slightly slower, works normally |
| Downloading large attachments | Instant | Streamed; large files take a while |
| Today, reports, AI Chat | Yes | Yes |
| Library | Yes | **Not included**, because it depends on local files and the semantic search service |
| AI answers in search, long bulk jobs | Yes | No; do these on your computer |

In short, use it for reading and light work, and leave the heavy lifting for when you're at your Mac.

:::caution[Your Mac has to stay on and online]
Your Mac is where the remote web app gets its data. If it's asleep, off, or offline, you won't see anything new.
:::

## Setting one up

The remote web app doesn't work out of the box. The App takes care of the part on your computer; your job is to open it up to the outside safely. There are roughly three steps:

1. **Make sure the local API service is running.** Under **Settings → Storage & Remote → "Remote access"**, check that "Run the local API service" is on; "Status & access" shows whether it's running. It listens on `127.0.0.1:8200` by default, reachable only from your computer. AI Chat, saving drafts, and the notification center all depend on it too, so don't turn it off.

2. **Create a reverse tunnel** from that local port to a public address, such as `https://<your-domain>`. A service like Cloudflare Tunnel is a common choice. The advantage is that your Mac doesn't need a public IP address, and you don't have to forward ports on your router.

3. **Add access control** that only lets you in. We recommend putting a sign-in in front of the tunnel, such as a single sign-on gateway with a list of allowed email addresses, so strangers are stopped at the sign-in page and never reach MailAgent. If you use Cloudflare Access, also fill in "Team domain" and "Application Audience Tag" on the same settings page, then click "Restart local API service". Without the audience tag, requests from outside are refused.

Once you've signed in, open your address in any browser and you'll see the same interface. On an iPhone or iPad, open it in Safari, sign in, and choose **Add to Home Screen** from the share menu to use it like a full-screen app.

:::note[This takes some hands-on server experience]
The exact steps for the tunnel and access control depend on which services you choose and how you set up sign-in, so they aren't covered here.
:::

## Security

- Everything travels over HTTPS.
- Your mail and attachments stay on your Mac, and no mail content is stored in the cloud. Only the model providers you've set up receive content, and only the part the AI uses.
- The key used for actions that change things (flagging, resyncing, and so on) is only used by the backend on your Mac and never reaches the browser.

## FAQ

- **It won't open, or keeps loading.** Check that your Mac is on and online, and that both the local API service and the tunnel are running.
- **Sign-in is refused.** Check that you're using the account you allowed in your access control.
- **It doesn't look like an app on my phone.** Open it in Safari and use **Add to Home Screen**. It's only full screen when you start it from the home screen icon.
