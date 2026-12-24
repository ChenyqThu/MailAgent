---
title: Connect Your Corporate Mailbox via DavMail (Recommended)
description: If your company mailbox is Exchange / Microsoft 365, install DavMail in the App with one click and sign in with your work account; how to recover when the sign-in expires; and how to connect a DavMail you run yourself.
---

If your mailbox is **corporate Exchange / Microsoft 365**, we recommend **DavMail** as MailAgent's mail source. DavMail is built into the App: click once to install it, sign in once with your work account, and you are done. No commands to type and no config files to edit. The steps are the same on macOS and Windows.

If your mailbox is already signed in within Mail.app (macOS) or classic Outlook (Windows) and that works for you, skip this page and go to [In-App First-Time Setup](/en/101/onboarding/).

## Install and sign in inside the App

You can do all of this in the setup wizard the first time you open the App. If you already use MailAgent and want to switch to DavMail, go to **Settings → Accounts & Sync → "Mail account & connection"**, set the mail source to "DavMail", and use the "Built-in DavMail" card.

The setup wizard is currently in Chinese only. The button names below are the ones you see in Settings; the wizard has the same buttons in the same order.

### Step 1: Choose DavMail

Pick DavMail as the mail source and enter your work email address. In the wizard, tick the box confirming you have read the requirements, and keep the built-in deployment option selected.

### Step 2: Pick an access method and install

"Microsoft 365 access method" has two options:

| Access method | Who it's for | What to know |
|---|---|---|
| **Official Microsoft 365 access** | Long-term use of a company mailbox | Uses the interface Microsoft officially provides. Your company may require an IT admin to approve it first |
| **Outlook Desktop Simulation (No IT approval)** | A personal trial | No admin approval needed, but it may not meet your company's IT rules |

Then click "One-click install & start". DavMail needs Java 11 or later. If your computer doesn't have it, turn on "Download Java automatically if it's missing" and setup downloads a copy for DavMail to use on its own.

When the status changes to "Running", you can sign in. The App sets the ports and the encryption key for you.

### Step 3: Sign in with your work account

1. Click "Open sign-in page in browser" and sign in with your work account, including any two-step verification.
2. After you sign in, the browser stops on a blank page or says it can't open the page. This is expected; there is no need to wait for it to load.
3. Copy the **full address** from the browser's address bar, paste it into "Callback address" in the App, and click "Complete sign-in".
4. Once the App confirms the sign-in, mail sync can start. If you switched in Settings, restart the background service when the App asks you to.

:::tip[No `code=` in the address bar?]
Press `F12` to open the browser's developer tools, switch to the Network panel, and sign in again. Then find the last red (failed) request, copy its full Request URL, and paste that into "Callback address".
:::

The sign-in link is valid for about 10 minutes. If it expires, click "Get a new link" and sign in again.

### Step 4: Choose folders to sync

The inbox and sent items sync by default. You can add other folders you created in Outlook here, or skip this and change it later in **Settings → Accounts & Sync → "Folders"**.

## Managing it day to day

Everything is in the "Built-in DavMail" card under **Settings → Accounts & Sync → "Mail account & connection"**: check that it is "Running", start, restart, or stop it, or sign in with a different account. DavMail runs while the App is open, and the App restarts it if it quits unexpectedly.

"Messages read per folder", on the "Folders" page of the same group, defaults to 500, which means only the latest 500 messages in each folder are read. A larger number reaches older mail but makes every sync slower. Mail already stored on your computer is not affected.

## When the sign-in expires

Work account sign-ins expire, and your company's policy decides how soon. The App assumes 30 days by default and reminds you before that.

Once it expires, new mail stops arriving; mail that has already synced is not affected. To recover, sign in again: open "Re-authorize / switch account" under **Settings → Accounts & Sync → "Mail account & connection"** and repeat Step 3 above. Mail sync resumes on its own.

If an administrator removes your device from the company, the existing sign-in stops working right away, and you need to sign in again in the same way.

## What DavMail is, and why we recommend it

DavMail is a small open-source program that runs on your computer. It translates Microsoft's mailbox interface into standard mail and calendar protocols. MailAgent sends and receives mail and reads your calendar through it, without relying on the Mail.app window.

| Dimension | DavMail | AppleScript (Mail.app) |
|---|---|---|
| **Fetch speed** | ~236 ms per email | ~1 s per email |
| **Other apps needed** | Mail.app doesn't need to be open | Mail.app must be signed in and running |
| **Rich-text Reply All** | Works properly and folds into the original conversation in Outlook | Formatting and threading are unreliable |
| **Syncing other folders** | Supported | Not supported |
| **Calendar** | Reads the full calendar in your work mailbox (macOS only) | Only meeting invitations that arrive by email |
| **System permissions** | Almost none | Needs Full Disk Access and Automation |

You can switch back at any time: on the same settings page, change the mail source to "Mail.app" ("Outlook (this computer)" on Windows) and restart the background service.

## Running DavMail yourself (existing deployments and source installs)

:::caution[Skip this section if you use the built-in DavMail]
It is only for two cases: you already maintain your own DavMail, or you [run the backend from source](/en/101/install-backend/) without the desktop App.
:::

### Prepare DavMail

Download DavMail from [davmail.sourceforge.net](https://davmail.sourceforge.net/). Use version 6.8 or later; earlier versions only support EWS, which Microsoft now blocks. You also need Java 11 or later.

Pick a directory for the configuration, written as `/absolute/path/davmail` below, and create `config/davmail.properties` in it:

```properties
# Use Microsoft Graph
davmail.mode=O365Graph
davmail.authentication=O365Manual
davmail.graph.deltaSync=false
davmail.oauth.tokenFilePath=/absolute/path/davmail/token/token.dat

# Public client_id of the Outlook desktop app, for personal trials only
davmail.enableOidc=false
davmail.oauth.clientId=d3590ed6-52b3-4102-aeff-aad2292ab01c
davmail.oauth.redirectUri=urn:ietf:wg:oauth:2.0:oob

# Listen on this computer only
davmail.bindAddress=127.0.0.1
davmail.allowRemote=false
davmail.imapPort=1143
davmail.smtpPort=1025
davmail.caldavPort=1080
davmail.ldapPort=0
davmail.popPort=0
davmail.smtpStartTls=false
davmail.imapStartTls=false

davmail.server=true
davmail.disableUpdateCheck=true
davmail.logFilePath=/absolute/path/davmail/logs/davmail.log
```

If your company has approved its own app registration, set `davmail.enableOidc` to `true`, replace `clientId` and `redirectUri` with that app's values, and add `davmail.oauth.tenantId`.

Comments must be on their own line. In `davmail.imapPort=1143  # IMAP`, the trailing text becomes part of the port value and the port fails to parse.

### Keep DavMail running

Use PM2 to supervise the `java` process and restart it if it crashes:

```bash
pm2 start "$(which java)" --name davmail-poc -- \
  -Xmx512M -jar /absolute/path/davmail/davmail.jar \
  /absolute/path/davmail/config/davmail.properties

pm2 save        # save the process list
pm2 startup     # run the printed command once to start on boot
```

After editing `davmail.properties`, restart it with `pm2 restart davmail-poc`.

### Point MailAgent at it

**Desktop App**: during first-time setup, choose the option to connect to an existing external DavMail. If you already use the App, go to Settings → Accounts & Sync → "Mail account & connection", open "Use an external self-hosted DavMail bridge", and click "Switch to external DavMail". Then check the address, ports, and encryption key. If DavMail is not in the default location, also add `DAVMAIL_ROOT=/absolute/path/davmail` to the `.env` file in the [data directory](/en/101/updates/) so the App can find its configuration.

**From source**: in the `.env` file at the repository root:

```bash
MAILAGENT_BACKEND=davmail
USER_EMAIL=your@company.com
DAVMAIL_POC_CIPHER_KEY=any-fixed-string
DAVMAIL_IMAP_PORT=1143                # all three ports must match davmail.properties
DAVMAIL_SMTP_PORT=1025
DAVMAIL_CALDAV_PORT=1080
DAVMAIL_ROOT=/absolute/path/davmail
```

Then run `pm2 restart mail-sync`.

The encryption key can be any string, but don't change it once it is set. DavMail uses it to encrypt the stored sign-in. If the key doesn't match, the log shows `BadPaddingException` and you have to sign in again.

### Sign in, and sign in again

In the desktop App, go to Settings → Accounts & Sync → "Mail account & connection", click "Re-authenticate" on the "Exchange account sign-in" row, and follow Step 3 above.

Without the desktop App, use the command line. The second command writes the sign-in to disk, so `MAILAGENT_CLI_API_KEY` must be set first (see the [auth contract](/agent/auth/)):

```bash
mailagent -o json davmail auth-start                        # prints a sign-in link to open in your browser
echo "<callback address>" | mailagent -o json davmail auth-complete   # paste the full address you land on
```

If the log shows `AADSTS700003`, the device was removed from the company and automatic renewal can't recover it. Sign in again.

### Confirm DavMail is running

```bash
nc -zv 127.0.0.1 1143                                # incoming mail port, expect succeeded
nc -zv 127.0.0.1 1025                                # outgoing mail port, expect succeeded
tail -n 30 /absolute/path/davmail/logs/davmail.log   # there should be no auth errors
mailagent admin health -o json | jq .data.healthy    # expect true
```

## EWS Shutdown and Graph Migration

EWS is Microsoft's older mailbox interface. On Microsoft's published schedule, Exchange Online blocks EWS by default from 2026-10-01 and retires it completely on 2027-04-01.

- **Built-in DavMail**: not affected. It uses the newer interface, Microsoft Graph.
- **Mail.app or local Outlook**: not affected. These mail sources don't go through DavMail.
- **A DavMail you run yourself**: check `davmail.properties`. If `davmail.mode` is `O365Manual`, or anything other than `O365Graph`, it still uses EWS and needs to change.

To switch:

1. Upgrade DavMail to 6.8 or later.
2. Set `davmail.mode`, `davmail.authentication`, and `davmail.enableOidc` as shown above. `davmail.authentication` is required; without it, sign-in fails.
3. Restart DavMail and sign in again. The two interfaces don't share sign-ins, so switching back also needs a new sign-in.

Mail already on your computer does not need to sync again.

Watch for one thing with `davmail.enableOidc=false`: some DavMail builds fall back to an EWS sign-in when they renew. The sign-in then stops working after about an hour and `token.dat` is emptied. The simplest fix is to use the DavMail built into the App. If you want to test a new build first, give it separate ports and a separate `tokenFilePath`, and leave the one you rely on alone.

## Next up

With the mailbox connected, go back to **[In-App First-Time Setup](/en/101/onboarding/)** to add a model provider and turn on the other features you need.

---

> Learn more: [(Developer) Run the Backend from Source](/en/101/install-backend/) · [Ops & Health Checks](/agent/ops/)
