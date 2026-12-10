---
summary: "Install Guild, connect a model, and try the Chief of Staff, workers, schedules and Telegram."
read_when:
  - Installing Guild for the first time
title: "Your first 5 minutes with Guild"
---

# Your first 5 minutes with Guild

This guide takes you from download to a useful answer. You need an Apple Silicon Mac with macOS 13.5 (Ventura) or later.

## 1. Install

1. Go to the [latest release](https://github.com/rivetfields-research/guild-oss/releases/latest) and download the `.dmg` file under Assets (its name looks like `Guild-1.0.0-arm64.dmg`).
2. Open the `.dmg` and drag Guild into Applications.
3. Open Guild from Applications.

Guild keeps itself up to date. When a new release is out, it offers to restart into it. You can also use Guild > Check for Updates….

## 2. Connect a model

Guild doesn't have its own account. It uses a model you already have.

1. On "Connect the AI you already use", click **Get started**.
2. On "Connect a model", pick one:
   - **ChatGPT / Codex** or **Claude**: sign in with the subscription you already pay for. Your browser opens for the sign-in.
   - **Ollama** or **LM Studio**: a model running on this Mac. Start its server first.
   - **Paste an API key**: a key from OpenAI, Anthropic, Google Gemini, OpenRouter or another provider.
3. Click **Choose a model**. Guild picks a strong default. You can change it any time in Guild > Accounts and Models.

You can connect more than one. Add or remove them later in Guild > Accounts and Models.

### Let Guild use your Mac (optional)

Guild can ask for two macOS permissions, Screen Recording and Accessibility, so the Chief can see your screen, click and type. You can choose **Skip for now** and turn them on later from Guild > Allow Computer Control….

## 3. Talk to your Chief of Staff

Your workspace opens on the Chief of Staff chat. Type in "Message your Chief of Staff…" and press Enter. Three good first asks:

1. **"What can you do for me?"** The Chief explains what it can set up and what it needs from you.
2. **"Catch me up."** Once your workers and schedules have run, this gives one short message: what got done, what failed, what's waiting on you and what runs later today. The first time, the Chief offers to send it every morning at 8:00 AM.
3. **"Find the three most useful articles this week on electric bikes and link each one."** Use any topic you care about. The Chief researches and links every item to its source.

When you make a commitment in chat, like "I'll send the deck Friday", the Chief offers to track it as an open loop and can remind you before it's due.

## 4. Add a worker

Workers do focused jobs for the Chief, each with its own instructions, tools and model.

- Open **Agents** in the sidebar and click **New agent**. The Chief's chat opens with "Set up a new worker for me: " ready. Finish the sentence, for example "a worker that watches my competitors' pricing pages", and send it.
- Or just ask the Chief: "Set up a worker that drafts my weekly update."

The Chief tells you what it set up. Worker chats are listed in the sidebar under Worker chats.

## 5. Create a schedule

Ask the Chief in plain words:

- "Every weekday at 8 AM, send me a short summary of my calendar."
- "Tomorrow at 9, remind me to call Sam."

Your schedules are listed under **Automations** in the sidebar, where you can see their runs and turn them off.

Schedules only run while Guild is open. Guild turns on Guild > Open Guild at Login the first time you make a schedule, unless you already chose. It also keeps the Mac from idle-sleeping while a task is due, but it can't wake a Mac that is asleep or has its lid closed.

## 6. Connect Telegram

To message your Chief from your phone:

1. Click **Settings** at the bottom of the sidebar, then open **Channels**.
2. Next to Telegram, click **Set up for me**. The Chief's chat opens with the request ready. Send it.
3. The Chief opens Telegram in its own browser and creates a bot with @BotFather. If Telegram asks you to sign in, do that yourself.
4. The Chief asks before it saves the bot's token, then turns the channel on and sends you the bot's link.
5. Open the link on your phone and message the bot.

The same Channels page lists the other services you can connect.

To connect Gmail, Calendar and Drive, open Guild > Accounts and Models and follow the Google section. Its "Set it up for me" button hands the Google Cloud steps to the Chief.

## Where things live

| What                                        | Where                                  |
| ------------------------------------------- | -------------------------------------- |
| Models, subscriptions, API keys, Google     | Guild > Accounts and Models…           |
| Sign out                                    | Guild > Sign Out…                      |
| Computer control permissions                | Guild > Allow Computer Control…        |
| Open at login                               | Guild > Open Guild at Login            |
| Updates                                     | Guild > Check for Updates…             |
| Channels (Telegram and others), Voice, more | Settings, at the bottom of the sidebar |
| Schedules                                   | Automations, in the sidebar            |
| Workers                                     | Agents, in the sidebar                 |
| Report a bug                                | Help > Report a Problem…               |

If something goes wrong, ask the Chief first. It knows where Guild's settings and logs are and reads the actual error before suggesting a fix. If that doesn't help, Help > Report a Problem… opens a GitHub issue with your Guild version filled in.

What stays on your Mac and what leaves it is in [privacy.md](privacy.md).
