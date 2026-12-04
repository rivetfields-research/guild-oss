---
name: morning-catch-up
description: "Morning catch-up for the owner: what each worker finished, what failed or ran late and why, what is waiting on the owner (approvals, questions), and which schedules run later today, in one short linked message. Use when the owner asks \"what did I miss\", \"catch me up\", \"morning catch-up\", \"what happened overnight\", or when a scheduled Morning catch-up run starts."
metadata: { "openclaw": { "emoji": "☀️" } }
---

# Morning catch-up

One short message that tells the owner what happened while they were away and what needs them. Built only from what Guild recorded; nothing invented.

## 1. Gather

Call `catch_up` once. It only reads.

- Default window: the last 24 hours. If the owner names a time ("since Friday", "since 6 pm"), pass `since` as an ISO time in their time zone. If this chat already had a catch-up today, pass `since` as the time of that one.
- If you don't have `catch_up`, use what you have: `sessions_list` with `activeMinutes` (worker sessions), the `automations` tool with `runs` and `list` (schedule runs and what's next). Say in one line that approvals and questions weren't checked.

## 2. Write it

Use these sections, in this order, and leave out any section that is empty. No intro, no sign-off.

1. **Needs you**: `waitingOnOwner` approvals and questions. Lead with this. Say what each one is, who asked, and when it expires if that's soon.
2. **Done**: `finished.workers` and `finished.schedules`. One line each: who (worker or schedule name), what they produced, link.
3. **Problems**: `problems.failedWorkers`, `problems.failedSchedules`, `problems.lateSchedules`. Say why in plain words, from the recorded `error`, `status` or `late`/`why` fields. If no reason was recorded, say "no reason recorded" rather than guessing.
4. **Still running**: `stillRunning`, only if there is any.
5. **Today**: `comingUpToday`, as local times (the result's `window.timeZone`), for example "9:00 AM Standup notes".

Rules:

- **Short.** One line per item, at most about 15 lines in all. If a group has `more`, say "and N more" with a link to where they are (Sessions or Automations).
- **Every item linked.** Use the item's `link`. If it has none, name where it is: the worker's chat under **Agents**/**Sessions**, or the schedule under **Automations**. Never make up a URL.
- **Nothing invented.** Only report what the result says. Don't infer outcomes from a session title, and don't call something done when its status isn't `done`. `otherActivity` (sessions with no run status) goes in only if its last message clearly says what was done; otherwise leave it out.
- **Say what you couldn't see.** If `unavailable` lists sources, add one closing line: "Couldn't check: …". Don't present a missing source as "nothing there".
- **Nothing at all?** Say so in one line: "Quiet night: no worker activity, nothing waiting on you, nothing scheduled for today."
- Don't approve, retry or answer anything on the owner's behalf. Offer it ("Want me to rerun the CRM sync?") and wait.

## 3. Offer a daily catch-up (first time only)

If the owner asked for this by hand and the `automations` list has no job named "Morning catch-up", end with one line offering to send it every morning at 8:00 AM their time. Offer once per chat; don't repeat it.

If they say yes, create it with the `automations` tool: name "Morning catch-up", a cron schedule `0 8 * * *` in the owner's time zone, an agent turn for the Chief with the message "Morning catch-up: what did I miss?", delivered to this chat. Tell them it's under **Automations**, where they can change the time or turn it off.
