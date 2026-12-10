---
summary: "What Guild keeps on your Mac, what it sends to the services you choose, and what it never sends."
read_when:
  - Deciding whether to use Guild
  - Checking what leaves your Mac
title: "Privacy"
---

# Privacy

Guild runs on your Mac. There is no Guild account and no Guild server. Guild sends no telemetry, analytics or crash reports.

This page lists what stays on your Mac and every place Guild sends data, and when.

## What stays on your Mac

- **Your chats.** Conversations with the Chief of Staff and workers, and their history.
- **Your files.** The Chief's workspace and anything workers create in it.
- **Settings and schedules.** Your workers, automations, channels and other settings.
- **Sign-ins and keys.** API keys, subscription sign-ins and channel tokens are saved in Guild's secret store in its data folder, which only your Mac user account can read. Google sign-in tokens are kept in the macOS Keychain.

All of this lives in `~/Library/Application Support/Guild` and `~/Library/Application Support/guild-desktop`. Deleting those folders removes it. Google tokens stay in the Keychain until you remove them, for example in Keychain Access.

Guild's engine listens only on this Mac (`127.0.0.1`). It does not announce itself on your network.

## What goes to your model provider

When you send a message, Guild sends the conversation to the model provider you chose, so it can answer. That includes your message, earlier messages in the chat, the Chief's instructions, and any file, web page or tool result the Chief adds to the chat.

- **Subscriptions** (ChatGPT, Claude, GitHub Copilot, OpenRouter) and **API keys** (OpenAI, Anthropic, Google Gemini and others): the data goes to that company and is covered by its privacy terms.
- **Local models** (Ollama, LM Studio): the data stays on your Mac.

Each worker can use a different model. Its chats go to that worker's provider.

## What goes elsewhere, only if you turn it on

- **Telegram and other channels.** If you connect a channel, messages you send and the Chief's replies go through that service.
- **Google (Gmail, Calendar, Drive).** If you connect Google, the Chief reads and acts on your Google data through Google's API, using your sign-in.
- **Computer and browser control.** If you allow it, the Chief can open websites and use apps for you. The websites it visits see that visit as they would see yours. The computer-control helper Guild runs has its own usage reporting turned off.
- **Voice.** Dictation with whisper.cpp runs on your Mac. Talk with a realtime voice provider (OpenAI, Google Gemini Live, xAI) sends your audio to that provider.
- **Speech model download.** If you click download in Settings > Voice, Guild fetches the speech model from Hugging Face. Nothing downloads until you click.
- **Skills and plugins catalog.** If you browse or install skills or plugins from the catalog, Guild contacts ClawHub (`clawhub.ai`), the public catalog it shares with the OpenClaw project.
- **Web search and other tools.** If the Chief searches the web or uses a tool you connected, the search or request goes to that service.

## Updates

Release builds check this repository's GitHub Releases for a new version when Guild starts and every 4 hours after that. The request goes to GitHub (`github.com` and its download servers) and carries nothing about you beyond what any download does, such as your IP address. When an update is ready, Guild offers to restart into it.

The engine's own update and version check, inherited from OpenClaw, is turned off in Guild.

## Reporting a problem

Help > Report a Problem… opens a new GitHub issue in your browser. It fills in your Guild version and macOS version. Nothing is sent until you submit the issue yourself. Remove keys, tokens, emails and anything else private before you paste logs.

## No telemetry

Guild doesn't collect usage statistics, analytics or crash reports, and doesn't send any to us or to anyone else. We count downloads from GitHub's release download counts.

If you find something in the code that sends data somewhere not listed here, please [open an issue](https://github.com/rivetfields-research/guild-oss/issues/new?template=bug_report.yml) or, if it's a security problem, follow [SECURITY.md](https://github.com/rivetfields-research/guild-oss/blob/main/SECURITY.md).
