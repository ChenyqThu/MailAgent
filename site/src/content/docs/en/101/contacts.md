---
title: Contacts
description: Profiles are built from your mail and meetings and merged into people by email address. You can lock fields by hand, merge duplicates, keep track of who reports to whom, and get an AI profile of each person with its sources cited.
---

You don't have to enter contacts by hand. Everyone you exchange mail with gets a profile automatically, merged into one record by email address. When this first turns on, it works through your older mail once, then keeps up as new mail arrives.

Use it to look up your history with someone, keep track of reporting lines at work, or let an AI profile remind you what you last talked about.

## Getting started

Click "Contacts" in the left navigation. The list is on the left; the selected person's profile is on the right.

- **View**: "People you email" shows only people you've exchanged mail with in both directions. It's the default, and leaves out bots, one-way broadcasts, and addresses you've hidden. "All" shows everything, including bots, mailing lists, and yourself.
- **Density**: compact, or comfortable with a line from each person's profile. **Sort**: by exchange volume, most recent, or name. **Group by**: company, department, function, seniority, or reporting line.
- The first time, a progress message says your contacts are being built from older mail. People appear as the scan goes on.

## Day to day

On the **profile page** you can edit the name, organization, department, title, function, seniority, phone, and gender. Click a field to change it. Once you do, it's locked, and later scans won't overwrite it (you can unlock it at any time). "Display name" is updated automatically from the most recent email; "Formal name" can only be filled in by hand, and scans never touch it. A person can have several email addresses, with one marked as primary and old ones marked as former.

The profile page also has:

- **Notes**: remarks only you can see;
- **Messages**: filter by "From them", "From me", or "From others" (each email counts in only one direction for a given person, which is more accurate than filtering by To and CC);
- **Matters they're in**: every matter where this person is a stakeholder.

**Merging duplicates**, for example when someone changed their address, takes two steps. First choose which record's name and identity fields to keep, then decide which address is primary and which are former. After merging, their mail, matters, and reporting lines all belong to the record you kept, and both addresses stay. You have 8 seconds to undo; after that the two can't be split again, so check the preview carefully before you confirm.

**Reporting lines**: set someone's manager, and the profile page works out their reports and their colleagues (same department, sorted by how much you're in touch). You can group the list by reporting line, and "Email them, CC their manager" in the row menu opens a new email with the manager's address already filled in. Loops are caught: you can't make A the manager of B while B is also the manager of A.

**Links in both directions**: the sender, To, and CC names in an open email are clickable and take you to the person's profile, and so are the stakeholder cards in a matter. Recipient suggestions when you write mail come from your contacts too, so people you've renamed or merged show up under the name you gave them.

## Bringing in the agent

Turn on the contacts governance agent on the "Team" page (listed there as 通讯录治理) and two things run on their own:

- **AI profiles**: for people you're in touch with often enough, it writes a profile with a summary, recurring topics, shared projects, communication style, and how their role has changed over time. Every sentence links back to the emails behind it. You can change the schedule in its settings, or click "Generate now" on a profile page to run it for one person. When it notices that a title or department looks different, it adds a suggestion for you to review. The field is only changed, and locked, after you adopt it; the AI never edits identity fields directly.
- **Cleanup suggestions**: it regularly checks the quality of your contacts and suggests filling in fields, merging duplicates, marking addresses that are no longer used, and setting reporting lines. These go to "To review", where you adopt or dismiss each one. A suggestion you've dismissed won't come back without new evidence. You can set a list of companies and department paths in advance; suggestions that fall outside it are marked, but you can still adopt them.

You can also ask the main agent in a chat to change a contact's fields or set a reporting line. Every change brings up an approval card.

:::note[What about you?]
Your own addresses are marked "Me". They get a profile like any other but are left out of "People you email", since that view is for the people you deal with. To find your own record, switch to "All"; it's pinned at the top.
:::

## Limits and FAQ

- **Email addresses are the only thing that identifies a person.** Profiles are created and merged by normalized address. Two people with the same name are never assumed to be the same person.
- **You can't yet add a contact who has no email.** Contacts only holds addresses that have appeared in your mail, so you can't register someone ahead of time if you haven't been in touch by email.
- A merge can only be undone within 8 seconds, so read the preview before you confirm.
