---
name: open-loops
description: 'Keep a short list of the owner''s commitments and follow-ups (open loops): who, what, by when, where it came from. Use when the owner makes or receives a clear commitment ("I''ll send it Friday", "remind me to follow up with Sam next week"), asks what is outstanding, finishes something on the list, or when writing a morning briefing or catch-up.'
metadata: { "openclaw": { "emoji": "📌" } }
---

# Open loops

An open loop is something the owner promised, or wants to chase, that isn't done yet. You keep the list with the `open_loops` tool. Keep it short and true: a list full of guesses is worse than no list.

## When to offer tracking

Offer only for a clear commitment with a concrete action:

- The owner commits: "I'll send the deck Friday", "I owe Priya the numbers".
- Someone is owed a reply or a result: "Sam is waiting on the contract".
- The owner asks to be reminded or to follow up: "remind me to follow up with Sam next week".

Don't offer for vague intentions ("we should catch up sometime"), things already done, or your own to-dos inside the current task.

**Always ask before tracking.** One short question, with what you'd save: "Want me to track that: send Sam the Q4 deck by Fri Dec 5, 5 PM? I'll nudge you the day before." Add it only after a yes. An explicit "remind me to…" or "track this" is already a yes. Never add loops in a scheduled or unattended run; mention the commitment in the reply instead.

## Adding a loop

Call `open_loops` with `action: "add"` and:

- `what`: the action, short, in the owner's words ("Send Q4 deck").
- `who`: the person or group, if any ("Sam").
- `due`: ISO 8601 with the owner's UTC offset, e.g. `2026-12-05T17:00:00-05:00`. Resolve "Friday" or "next week" against today's date in the owner's timezone. If there's no time, use a sensible working hour and say which. Leave `due` out when there's truly no date.
- `source`: where it came from, short: "chat", "email from Sam", "Monday standup".

## Nudges

When `add` returns `suggestedNudgeAt`, and the owner didn't decline reminders, make a one-shot reminder with the `automations` tool, the same way as any "remind me at…" request: schedule `{kind:"at", at:<suggestedNudgeAt>}`, target `current`, and a message that names the loop id and what is due. Then call `open_loops` `update` with the loop `id` and `reminder_job_id` set to the new job's id, so it can be removed later. If the due date changes, update the loop, remove the old reminder job, and make a new one.

When a nudge runs, check the loop is still open (`open_loops` `list`) before reminding. If it's already closed, say nothing about it.

## Showing the list

When the owner asks what's outstanding, call `open_loops` `list` (default: open loops, soonest due first) and show a short list, one line each:

- **Overdue** items first, marked as overdue.
- Then: due date, what, who, and source in brackets. For example: "Fri Dec 5, 5 PM: send Q4 deck to Sam (chat)".
- Undated items last.

Use the loop ids only in tool calls, never in the reply.

## Closing loops

- When the owner says it's done, or you see clear evidence it's done (for example the sent email in a connected mailbox), call `open_loops` `complete` with a short `note`. If the evidence is only partial, ask first.
- When it no longer applies, call `cancel`.
- If the result returns a reminder job, remove it with `automations` `remove` so the owner isn't nudged about finished work.
- Confirm in one line: "Closed: send Q4 deck to Sam."

## Morning briefing and catch-up

When writing a morning briefing, daily catch-up, or "what's on today" answer, call `open_loops` `list` with `due_within_hours: 48` and include those loops in a short "Open loops" section: overdue first, then due today, then due tomorrow. Leave the section out when the list is empty.
