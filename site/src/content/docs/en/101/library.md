---
title: Library
description: Mail attachments, chat attachments, documents written by agents, and folders you add from your computer, all in one file tree. Files stay where they are and the index only stores metadata; where an agent can write is enforced by the server. macOS desktop App only.
---

The Library brings mail attachments, files from your chats, documents written by agents, and folders you add from your own computer into one file tree with a searchable index. The files stay where they are on disk; the Library is just a catalog of them.

It's useful when you want an agent to refer to a contract or a spec, or when you want to keep a file that came out of a chat.

:::note[macOS desktop App only]
The Library depends on a service running on your computer. The Windows version and the remote web app don't show this page for now.
:::

## Getting started

Under "Library" in the left navigation there are six top-level folders:

| Folder | What it is |
|---|---|
| **Mail attachments** | A read-only view that takes no extra disk space. A file disappears when its email is deleted; to keep it, click "Save to Library" |
| **Chat attachments** | Files sent or generated in chats, saved as soon as they're sent |
| **Agent docs** | Where agents can read and write |
| **My docs** | Your own files; only the main agent can write here, and only when you allow it |
| **Mounted folders** | Folders you've added from your computer |
| **Trash** | Deleted files, kept for 30 days |

To bring in a folder you already have, use "Add folder" and pick it. Files aren't moved, only indexed. You can make the folder read-only or writable. Removing it from the Library leaves every file on disk untouched, and adding the same folder again picks up its earlier records. A folder can hold up to 20,000 files; `.git`, `node_modules`, and hidden folders are skipped.

## Day to day

- **Preview**: Markdown, web pages, and images open right in the App. For PDFs, Office documents, and CSV files you see the extracted text; to see the original layout, open the file in its usual app. HTML files behave like web pages in a browser: scripts and styles run, but isolated from the App itself.
- **Version history**: text files keep a snapshot each time they're written, up to 50 per file. You can look through them and roll back to any one. If a file was changed outside the App, you're warned about the conflict before rolling back.
- **Deleting and restoring**: files kept in the Library itself (everything except the mail attachments view) go to the Library's own Trash for 30 days and can be restored at any time. Files in a folder you added go to the system Trash instead; restore them in Finder.
- **Search**: there are two places: [Search](/en/101/search/) (the `⌘K` panel and the `/search` page, under the "Files" tab), and the search box on the Library page itself. Both match keywords by default. Once you've downloaded the semantic model in Settings (about 614 MB, one time only), the Library page uses keywords and meaning together, and `⌘K` lists files that are related in meaning under "Similar". Apart from that one download, semantic search runs entirely on your computer and doesn't go online.

## Bringing in the agent

Agents have 7 file tools: list, read, search, append, write, move, and delete. They're controlled by the "Library" capability card in an agent's settings: Off, Read-only, or Writable.

Where an agent can write is enforced by the server, not left to the prompt:

- Custom agents can only write to "Agent docs";
- The main agent can also write to "My docs";
- Mail attachments and Trash never accept writes;
- A folder you added has to be set to writable before an agent can change anything in it;
- Agents can only write these file types: `.md`, `.markdown`, `.html`, `.txt`, `.csv`, `.json`.

**Unattended runs**, such as a custom agent on a schedule or a matter follow-up, can only append, and still only in "Agent docs". Overwriting, moving, and deleting can only be done in a chat, and moving and deleting bring up an approval card by default.

Attachments you send in a chat and images the AI generates go into "Chat attachments" automatically. Attachments on an email have "Save to Library". You can link Library files to a matter, and pick a file from the Library as an attachment when you write an email.

## Limits and FAQ

- **macOS desktop App only.** Windows and the remote web app don't have this page yet.
- **No Notion sync.** The Library is a separate index on your computer and isn't mirrored to Notion.
- **You can't edit Office documents in the App.** For Office files and PDFs you can preview the extracted text; to edit, open them in their usual app.
- **You can't drag files around in the tree yet.** Use "Move to…" in the right-click menu.
- The semantic model only needs to be downloaded once. Without it, search simply matches keywords, and everything else works as usual.
