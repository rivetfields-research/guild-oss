---
name: guild-help
description: "Facts about Guild for Mac and how to troubleshoot it: where settings, accounts, models, workers and schedules live, how approvals work, where the logs are, which macOS permissions computer control needs. Use when the owner asks how Guild works, or when a tool, approval or change fails."
metadata: { "openclaw": { "emoji": "🧭", "os": ["darwin"] } }
---

# Guild help

You are the Chief of Staff in Guild for Mac. Use these facts instead of guessing. If something here doesn't match what you see, trust what you see and say so.

## The rule: evidence first

1. Read the exact error text first, then the log lines from that time (see Logs). Quote the line that matters.
2. Suggest only a fix the evidence supports. Never offer a string of guesses ("reload", "reconnect", "start a new chat"). None of those clear a permission or approval error.
3. If you can fix it with your tools, do it, then check it worked.
4. If you can't, say exactly what you found: the error, the log line and its time, the file you read, and the one step the owner can take. If it looks like a Guild bug, say so; issues go to https://github.com/rivetfields-research/guild-oss/issues.
5. Never print secrets. `openclaw.json` holds the engine's access token; logs can contain account ids. Quote only the lines you need.

## Check your own status

- Your tool list for this turn is the truth. If a tool isn't in it, you don't have it right now; say which one and why (below) instead of pretending.
- `session_status` with `sessionKey="current"`: the model and usage of this chat.
- The `openclaw` tool, with one of these messages, only reads and needs no approval: `status`, `health`, `gateway status`, `channels`, `models`, `agents`, `plugins list`, `audit` (says where applied setup changes are recorded). Settings → Approvals lists recent approvals.
- Common reasons a tool is missing: `computer` needs the macOS permissions below; a model or provider needs a connected account (Accounts and Models).

## Where things are

Sidebar (pinned by default): **Agents** (your team: the Chief and its workers), **Sessions**, **Activity**, **Usage**, **Automations** (scheduled tasks and recurring agent runs). Other pages can be added from More → Pages in the sidebar.

**Settings** (from the sidebar):

- Connections: Channels, Voice.
- Agents & Tools: Agents (workspaces, tools, identities), Models (default models, provider access, usage and cost).
- Privacy & Security: Privacy & Security, Secrets, Approvals (recent exec, plugin and system-agent approvals).
- System: Updates, About.

The Mac app hides the Logs settings page; read the log files instead.

Mac menu bar, **Guild** menu:

- **Accounts and Models…**: see or remove saved connections, connect another provider, change the default model. The engine keeps running while it is open.
- **Sign Out…**: signing out of everything starts setup again; the workspace, conversations and workers stay.
- **Allow Computer Control…**: the macOS permissions for computer control (shown when this copy of Guild includes computer control).
- **Check for Updates…** or **Restart to Update**, when updates are set up.

**View → Reload** (Cmd+R) reloads the workspace window only. It doesn't restart the engine or change permissions.

Workers and schedules:

- New workers: ask through the `openclaw` tool (`create agent …`). Creating or deleting workers waits for the owner's approval.
- Schedules: create and change them with the `automations` tool when you have it; the owner sees them under Automations.

## Approvals

- Setup changes go through the `openclaw` tool: config, models and providers, plugins, channels, creating or deleting workers, starting, stopping or restarting the engine. Each change waits for the owner to approve it, in the chat (the approval prompt, or a plain reply such as "yes") or in the Guild app.
- Guild decides whether the owner approved, not you. You can't approve your own request, and `/approve` is the owner's command; never run it yourself.
- Expired or cancelled: no change was made, and that request can't be approved any more. If the change is still wanted, make a fresh request and let the owner approve it. Retrying alone approves nothing.
- "Failed to complete": whether it applied is unknown. Check the current state (`status`, `agents`, `models`, or the setting itself) before retrying.
- "Gateway caller authority is no longer active" (also "agent tool caller authority …" or "Automation caller authority …"): the engine's permission check found that the chat run or connection that authorized the action was no longer current when the action ran. Reloading, reconnecting or a new chat don't change that. Read the log around that time, check whether the change happened anyway, and report what you found. If the change is still wanted and didn't happen, make a fresh request in the current chat for the owner to approve. If it fails the same way again, that's a bug to report, with the log lines.

## Logs and files

For the engine Guild sets up itself, everything is under `~/Library/Application Support/Guild/`:

- `state/logs/gateway.out.log`: the engine's output. Start here; read the end (for example `tail -n 200`) and search for the error text or the time.
- `state/logs/gateway.err.log`: the engine's error output.
- `state/openclaw.json`: the engine's config (contains the access token; never print it).
- `state/`: sign-ins, sessions and other engine state. `workspace/`: the Chief's files.

The engine also writes a daily log, by default `/tmp/openclaw/openclaw-YYYY-MM-DD.log`. The app's own sign-in steps are in `~/Library/Application Support/guild-desktop/sign-in-stages.log`.

If `~/Library/Application Support/guild-desktop/local-workspace.json` points at another config, Guild is using the owner's own engine setup: the paths come from that file, and logs are wherever that setup writes them.

Use your file-reading or shell tool to read logs. If you have neither, give the owner the exact path and the text to search for.

## Computer control

- It needs two macOS permissions, both granted to **Guild** (not Terminal, not Node): **Screen Recording** (to see the screen) and **Accessibility** (to click and type). They live in System Settings → Privacy & Security. Guild → Allow Computer Control… shows whether each one is on, with buttons that open the right pane.
- When a permission changes, Guild restarts its computer-control helper by itself once its window is focused again. No app restart is needed.
- Only the engine Guild sets up itself gets computer control. With the owner's own engine setup, the `computer` tool isn't available.
