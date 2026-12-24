---
title: Matters
description: Turn something you need to move forward into an object, with its background and goal, action items, stakeholders, and linked resources in one place. A follow-up agent regularly looks for new evidence and proposes updates, and you accept or reject each one.
---

An email is only a lead; the thing it's about is what you need to move forward. A matter takes something scattered across your inbox, calendar, and chats and turns it into one object with a background, a goal, and progress. When you need to follow up, that one page is enough.

Matters suit things like a partnership that takes many rounds of email, a purchase or contract you have to see through to the end, or a project milestone involving several people. For small one-offs, dealing with them right in Mail is faster.

## Getting started

Click "Matters" in the left navigation. There's nothing to turn on. "Inbox" is always pinned at the top and holds [tasks](/en/101/tasks/) that haven't been filed under a matter yet.

- **Create one**: click "New matter" and fill in a title, a type (you can define your own), a priority, and two separate fields: **Background** (how this came about and what limits it) and **Goal** (what will be true when it's done).
- **Create one from an email**: in an open email, click "Matters" in the toolbar and choose "Quick create". The email or the whole thread becomes the matter's first linked resource. To file it under a matter you already have, choose "Add to an existing matter".
- **Have it researched first**: choose "Create with AI research" when creating from an email, or click "Research and prefill" in the new-matter window. The agent reads the thread, looks through related mail and connected documents, and suggests a title, a description, stakeholders, and resources. You can change any of it, and it **never creates or writes anything on its own**.
- Before you save, if a similar matter may already exist, you're asked to check. It's only a reminder and won't stop you.

## Day to day

The list shows everything by default. You can switch to Active, Completed, Archived, or Trash (kept for 30 days). Filtering, grouping, and sorting share one menu. You can combine quick filters such as "Needs attention", "Waiting on others", "Due within 7 days / overdue", "P0–P1", "Has proposals to review", and "Missing next step", and group by status, due date, priority, or tag. Tags have both a shape and a color, so they're easy to tell apart.

Open a matter and, from top to bottom, you'll see its title and current status; its goal, completion criteria, and due date; its task list; and recent progress. Tasks are grouped into "Needs me", "Assistant is on it", "Up next", "Waiting on others", and "Done". The same tasks also appear on the [Tasks](/en/101/tasks/) page.

The rest is behind a row of buttons under the title. Click one and a panel opens on the right:

| Button | What's there |
|---|---|
| **Resources** | Linked emails and threads, links, attachments, and Teams conversations |
| **Stakeholders** | The people involved and the role each one plays |
| **Progress** | How the matter has unfolded, told in order |
| **What the assistant should know** | The background and goal, and what the agent may read when it follows up |
| **Runs** | A record of each follow-up run (only once follow-up is on) |

- **Completion criteria**: set a few checks that are clearly met or not, such as "Contract signed by both sides". When they're all ticked, you're told the matter can move to completed, but you always change the status yourself. It never changes on its own.
- **Action items**: there are six types (Action, Milestone, Decision, Blocker, Question, Note) and six statuses (Not started, In progress, Waiting, Blocked, Done, Canceled). Actions, blockers, and questions appear in the task list; milestones, decisions, and notes are recorded under progress.
- **Stakeholders**: pick people from your contacts and give each a role (Decision maker, Approver, Owner, Informed, External party, Other). Drag the key ones into "Core stakeholders" to keep them at the top. Tick "Waiting on them" and the matter shows that you're waiting; once the agreed time has passed, it joins the ones that need attention. If someone isn't in your contacts, you can add them by email address.
- **Linked resources**: emails and threads, external links, attachments and Library files, and Teams conversations. For each one you choose how much the agent can see: Read allowed, Metadata only, or Excluded. For web pages, versions are tracked. When a new version is found, the old ones are kept along with a note on what changed.

:::note[Progress and the operation log are different things]
Progress is a story you and the agent keep together: where things stand and what comes next. The operation log is an audit trail that can only be added to, never edited: who changed which field, and when. It's there for looking back and settling questions, not for everyday reading. Open it with "View operation log" in the Progress panel.
:::

## Bringing in the agent

Every new matter comes with a follow-up rule: check every 3 days, at 9 a.m. You can change it at any time. There are four kinds of triggers, and you can use several at once:

| Trigger | When it runs |
|---|---|
| Scheduled | At a fixed pace |
| Event | A new email or thread is linked, a linked document has a new version, or a linked meeting ends |
| Condition | A signal appears, such as "An unfinished action item is overdue", "Health drops to at risk", or "Waiting on someone for over 7 days" |
| Manual | Only when you ask |

The follow-up agent **reads but never writes**. It looks through mail, threads, and connected services (such as Notion or Jira) and turns what it finds into a proposal: update the status summary, add an action item, link a resource, add a stakeholder, record some progress. Each item waits for you to accept or reject it. The agent can't put a single word into the matter by itself.

Each item is labeled with what kind of change it is, to help you decide:

- **Fact**: backed by an email or document, so you can accept it as is;
- **Inference**: the agent's own reading, so it needs your judgment;
- **Field change / Action item / Linked resource / Progress entry**: these would change the official status, add or edit an action item, formally link a resource, or leave a progress entry.

Seven signals mark a matter as needing attention: Waiting overdue, Action overdue, Deadline near (within 7 days, or already past), Health declined, Needs review, Follow-up failed, and Context gap. You can mark a signal as resolved, be reminded again in three days, or dismiss it. A signal you've resolved won't bother you again unless its condition is met anew.

You can also **hand an action item to the assistant** and watch its status: Queued, Running, Waiting on you, Proposed, Done, Failed, or Canceled. If a key piece of information is missing, it stops and asks you instead of making something up, and only carries on with a new run after you answer.

The model, thinking effort, fallback models, and web access ("Full access (default)", "Search only", or "Off") can be set globally or for a single matter. The global settings are under **Settings → Matters → "Tags & follow-up"**, and you can also open them from a matter's details.

With a matter open, click "Ask AI" at the far right of the title bar (`⌘J`) to start a chat about it. The current status, the number of open action items and stakeholders, and a summary of pinned resources come along as context. If you ask it to change the matter, by default it just does. Changing the background, goal, or completion criteria, or accepting a proposal that would alter the status, priority, or due date, brings up an approval card first.

## Limits and FAQ

- **The default follow-up rule only applies to new matters.** Matters from before an upgrade don't get one automatically; add it on the matter's page if you want it.
- **Stakeholders' names and organizations come from your contacts.** Rename or merge people in Contacts, and every matter they're in is updated. A matter only stores what belongs to it, such as roles and notes.
- **Linked resources are references only.** Whether you're viewing one or seeing it cited in a proposal, the Library, the email, or the external document remains the source of its content.
- Resources and merges you've rejected won't be suggested again unless there's real new evidence.
