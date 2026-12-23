---
title: AI Chat
description: The main agent is always within reach. Ask from an email or a matter, or open a separate chat on the AI Chat page. Use @ to bring in emails, matters, files, and custom agents; actions like sending mail or changing your calendar need your go-ahead by default.
---

There's always a main agent in MailAgent you can talk to. It can read mail, look through matters and the Library, check your calendar, answer questions, write drafts, and get things done. By default, actions like sending mail, changing your calendar, or running commands on your computer bring up an approval card and wait for you. Things you can easily reverse, such as saving a draft, flagging an email, or editing a matter, it just does. You decide which ones ask first; see [Permissions and Approvals](/en/101/approvals/).

## Three ways in

**"Ask AI" in the title bar**: it's at the far right of every page (`⌘J`). Open it while you're reading an email and it already knows which email you mean. It can appear as "Floating", "Sidebar", or "Fullscreen", or open in a separate window, and you can switch at any time. Pick whichever keeps the page you're reading in view.

**The AI Chat page**: press ⌘O to go there with a new chat tab that isn't tied to any email. In the left navigation it shows the main agent's name. Use it for questions that span emails and matters, like "What did I discuss with this client last month?" or "Check whether the quote went out". Each time you press ⌘O you get another "New chat" tab, so you can have several going at once.

**From a matter or Teams**: click "Ask AI" while a matter or a Teams conversation is open, and that's what it brings along. For a matter, that includes the current status, the number of action items, and the stakeholders. If you ask it to change the matter, by default it just does; changing the background, goal, or completion criteria brings up an approval card first.

:::note[Different ways in, same assistant]
However you open it, it has the same memory and the same identity. The only differences are what it brings along by default and which list the chat history is kept in.
:::

## Bring things in with @

Type `@` in the message box and you'll see four groups: **Emails** (search by keyword), **Agents** (custom agents that are turned on), **Matters**, and **Library** (macOS desktop App only). Pick an email, a matter, or a Library file, and its content comes into this turn of the chat. Mention a custom agent and you're handing it the task by name: it works in its own separate chat and brings the result back.

## Attachments, images, and image generation

Drag in a Word, PowerPoint, or Excel file and the AI can read its text in the same turn. The conversion happens entirely in memory, and nothing extra is written to disk.

You can paste images (⌘V) or drag them in; both work the same. The image itself is sent to the model, so you can ask "What error is this screenshot showing?" or "What's wrong with this diagram?" You can send up to 4 at a time, up to 10 MB each; oversized ones are scaled down automatically. Images you've sent stay in the history, even after you switch chats or restart the App, and you can click one to enlarge it.

To have an image made, just say what you want, and the AI uses its image tool. You first need to set up an image model from OpenAI or an OpenAI-compatible provider in Settings. Generated images go into "Chat attachments" in the Library.

## Thinking effort

The message box has a thinking effort menu with six levels, from "No thinking" to "Max". Which ones you can choose depends on the current model; the rest are grayed out. The default is "Medium". Use a lower level for quick questions and a higher one for problems that take some untangling.

## Suggested follow-ups

After the AI answers, one or two follow-up questions you might want to ask appear below. Click one to send it. They're saved with the message, so they're still there when you switch chats or restart the App.

## Plan cards

When a task takes several steps, the AI shows a plan card listing each step and where it stands (Pending, In progress, Done, Blocked). A single search, summary, or translation doesn't get one, because not every request needs a progress chart.

## Typing while it's still answering

You don't have to wait for the AI to finish, even when it's paused for your approval. Press Return and your message joins a queue above the message box; queued messages are sent in order once this turn ends. Or choose "Insert now" to interrupt the current turn. If you click stop, queued messages go back into the message box and are only sent once you confirm, so nothing slips out by itself. Queued messages that haven't been sent are still there after you restart the App.

## Long chats: the context ring and compacting

A ring next to the message box shows how much of the model's context this chat has used, and changes color when it's getting high or close to the limit. Hover over it for the breakdown: system prompt, memory, chat messages, and tool definitions.

When a chat gets long, type `/compact` in the message box, or click "Compact context" on the ring, to condense everything so far into a summary and carry on. Nothing is deleted from the history, and you can still scroll up to read it. You're reminded at 80%. At 90%, it compacts automatically after the current reply finishes. And if a request happens to be refused for being too long, it compacts and tries once more instead of stopping with an error.

## Memory and the identity document

When you mention a lasting preference in a chat, such as "always reply in English" or who to copy on the weekly report, the AI makes a note of it and uses it in later chats. You can view, edit, or delete these memories one by one in Settings. The main agent also has an identity document you can edit, which sets its tone and its boundaries. Changes take effect in the next chat.

## When something goes wrong

If a reply fails, "Response failed" is followed by the actual reason: the HTTP status code and what the provider returned, not just a generic message. The same reason is written to the backend log `ai-gateway.log` in case you need to dig further. For setting up providers and models, see [Models and Providers](/en/101/models/).
