---
title: Skills
description: A skill packages a set of AI tools together with instructions for using them. Turn one off, and its tools and instructions won't be in your next chat. You can install skills made by others, or have the assistant turn the way you work into one.
---

In MailAgent, each kind of thing the AI can do is packaged as a skill: the tools themselves, plus instructions on how to use them. Skills decide what the AI knows and what it can touch. Manage them under **Settings → Models & AI → "Skills"**.

## What the list shows

Skills are sorted by where they came from: built-in (shipped with the product and trusted), user-created (ones the assistant put together with you in a chat), and third-party (skill packages you installed). Each entry shows whether it's on, how many API tools it offers, and what it's allowed to do. Open one to see the fingerprint of the current package, what it can read and write, and whether it can go online.

When you turn a skill off, its tools and instructions are left out of your next chat. That only decides whether the whole package is there. Whether each tool needs approval is set elsewhere.

:::note[Turning a skill on isn't the same as approving its tools]
"Skills" is about whether a whole package is available. For the chat tools that come with a skill, such as those in the "Skill management" and "Agent config" groups, whether they need approval is set under **Settings → Tools & MCP → "Built-in tools"**, not on this card. See [Permissions and Approvals](/en/101/approvals/).
:::

## Installing third-party skills

Ask the assistant in a chat to install an external skill package. It asks for your confirmation before downloading and again before installing, and that can't be turned off; see [Permissions and Approvals](/en/101/approvals/). You can also install one yourself in the "Install skills" section under **Settings → Models & AI → "Skills"**, from a GitHub repository, an npm package, a download link, or a local folder. Once installed, it appears in the list marked "Third-party".

## Turning the way you work into a skill

You don't need to write any code. Describe a way of working you use often, and the assistant will:

1. **Draft it**: it writes a skill draft, which you can see in the "Skill drafts" section under **Settings → Models & AI → "Skills"**, and runs a set of static checks on it;
2. **Ask you to confirm**: a card shows which files the draft contains and how the checks went;
3. **Publish it**: it's only installed after you confirm. An option on the card decides whether it's turned on at the same time.

Scripts in a draft are never run under any circumstances, even before you get to publishing. That's a hard guarantee built into the product, and no setting changes it.

## Trusting a particular version

For a third-party or user-created skill you've installed, you can mark the current version as trusted in the skill list. From then on, custom agents can run that version's scripts without asking each time. If anything in the skill's files changes, the trust ends automatically and shows as "Expired (package updated)", and you'll need to confirm it again.

## Importing and exporting

You can export a skill as an archive in either of two formats: the skill format, or the more widely used Agent Plugin format. You can also go the other way and import an Agent Plugin archive or folder. Whatever you import goes into drafts first and still has to be published and trusted as described above. If a package lists MCP servers, they're only shown to you; nothing is connected or authorized automatically.

## Offering a skill to other agents

If you want to make a skill available as a standard interface for other agents or scripts to call, that's a developer feature; see the [Skill Delivery API](/agent/skill-delivery/).

## FAQ

- **A skill shows 0 tools. Is it broken?** Not necessarily. The list counts tools offered through the API. Some skills, such as the ones for managing skills and custom agents, work through chat tools instead. Those aren't counted here, and their approval levels are under **Settings → Tools & MCP → "Built-in tools"**.
- **Does publishing take effect right away?** Publishing installs it. If you chose to turn it on at the same time, it's available from your next chat.
- **What should I do when trust has expired?** Once you've checked that the change to its files is fine, go back to the skill list and click "Trust this version" again.

---

> Learn more: [Skill Delivery API](/agent/skill-delivery/) · [MCP setup and skill packs](/agent/mcp-setup/)
