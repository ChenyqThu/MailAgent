---
title: Connectors
description: Through MCP, the assistant can read and write services like Notion and Jira. Notion and Atlassian connect directly to their official endpoints, 14 more are hosted by Composio, and you can add MCP servers of your own. You authorize in the browser, and credentials are stored encrypted on your computer.
---

The assistant in MailAgent can work directly with other services you use: search Notion pages, update Jira issues, read code on GitHub. This runs on MCP (Model Context Protocol), and in the App it's called "Connectors".

## What's in the catalog

There are 16 services so far, connected in one of two ways:

- **Direct**: Notion and Atlassian (Jira + Confluence). MailAgent connects straight to their official endpoints, with no third party in between.
- **Hosted by Composio**: the other 14, which are Asana, Figma, GitHub, Gmail, Google Calendar, Google Drive, Intercom, Linear, Outlook (calendar and contacts), PayPal, Sentry, Slack, Stripe, and X (Twitter). These go through Composio's cloud and need your own Composio API key.

The catalog also has two tools that are installed on your computer: **Browser Use** lets the assistant work with web pages, and **Desktop Use** lets it work with desktop apps. Click "Install & enable" to set one up. To connect an MCP server of your own, use "Add custom MCP".

:::caution[Where your data goes with Composio]
For connections hosted by Composio, everything sent to and returned from a tool passes through Composio's servers, and the authorization tokens are kept there, not on your computer. By default Composio keeps call logs, including their contents, for up to a year. If that bothers you, turn off log storage in Composio's own dashboard under "Settings → General". Notion and Atlassian connect directly and don't go through this.
:::

Composio has a free plan with 20,000 calls a month, usually enough for one person. Sign up at [app.composio.dev](https://app.composio.dev), create a key under "Settings → API Keys", and paste it into MailAgent to use the other 14 services.

## Connecting a service

Go to **Settings → Tools & MCP → "Connectors"**.

1. Find the service in the catalog and click "Connect".
2. Its authorization page opens in your browser. Sign in and approve, and you're brought back automatically.
3. Once connected, MailAgent fetches the list of tools the service currently offers.

Authorization tokens are stored encrypted on your computer and refreshed automatically before they expire. If a refresh fails, the status changes to "Authorization expired"; go through the steps above again.

:::caution[You can't connect from the remote web app]
Authorization has to return to an address on your own computer, so it only works in the desktop App, not in the remote web app.
:::

## Approval levels for each tool

Every tool in a connection has one of three levels:

- **No approval needed**: the AI uses it without showing a card.
- **Needs approval**: an approval card comes up before each use and waits for you.
- **Disabled**: the AI can't see the tool.

For a new connection, tools that only read start at "No approval needed". Tools that write, update, or are marked "Destructive" (they may overwrite or delete data) start at "Needs approval". If you change a destructive tool to "No approval needed", you're asked to confirm once more. You can also change the read, write, or update tools as a group, or reset everything to the defaults in one click.

Now and then a service retires a tool. It's then marked "Gone": its settings are kept, but the AI can't use it. When enough of them pile up, you can clear them all at once.

:::note[Same idea as the built-in tools]
Built-in tools for mail, calendar, and so on are covered in [Permissions and Approvals](/en/101/approvals/). Connector tools use the same three levels. Both are managed under **Settings → Tools & MCP**: built-in tools on the "Built-in tools" page and connections on the "Connectors" page.
:::

## Connections in custom and report agents

Custom agents and report agents each have an "External services" card, set per connection rather than per tool, with three levels: Off, Read-only, or Writable. On unattended runs, an agent can only use tools within what you've allowed; calls outside that simply don't happen.

Email preprocessing is a special case. External connections are off for it by default, and it has no way to show you an approval card. So if you turn them on, it only uses tools set to "No approval needed"; here, "Needs approval" amounts to disabled.

## Connection status and reauthorizing

Each connection's details show what it's authorized to do, how long the token is valid, when its tool list was last synced, and the most recent error. When authorization expires, you'll see "Reconnect". Go through the browser step again; there's no need to disconnect first. When you do disconnect, you can delete only the credentials (tool levels are kept and apply again when you reconnect) or clear the settings along with them.

## Pausing a connection

Connectors are on by default. To pause one service, turn off "Enable this connection" in its details. Its tools are no longer offered to the AI, while the authorization and tool settings are kept.

If the page says "Connectors are turned off", switch on "Turn on connectors" next to it, then quit and reopen MailAgent.

## FAQ

- **Do I have to use Composio?** Only for the 14 services other than Notion and Atlassian. Those two connect directly and don't need a Composio account.
- **Could the AI start using outside services on its own?** By default, tools that write or update need your approval every time, and tools that only read run right away. If you'd rather be careful, set the read tools to "Needs approval" too.
- **Can outside services see my data?** Only a service you've connected and allowed receives data, and only the part the AI uses when working with it. Services you haven't connected get nothing.

---

> Learn more: [Permissions and Approvals](/en/101/approvals/) · [MCP setup and skill packs](/agent/mcp-setup/)
