---
summary: "Guild is a Chief of Staff that runs on your own computer, using the models you already have."
read_when:
  - Introducing Guild to newcomers
title: "Guild"
---

# Guild

Guild gives you a Chief of Staff that lives on your computer. Tell it what you need, in chat or out loud. It plans the work, hands pieces to workers it sets up for the job, runs things on a schedule, and uses your browser and apps when you allow it.

It runs on the models you already have: a subscription you already pay for (ChatGPT through Codex sign-in, Claude, GitHub Copilot, OpenRouter), an API key, or a model on your own machine (Ollama, LM Studio). Guild has no account and no server of its own.

## Start here

- **Install and first run:** see the [README](https://github.com/rivetfields-research/guild-oss#download) for the download and the three-step first run.
- **Build from source:** [README: Build from source](https://github.com/rivetfields-research/guild-oss#build-from-source).
- **Voice:** replies use your Mac's voice; speech-to-text runs on your Mac with whisper.cpp; with a ChatGPT sign-in, Talk can hold a live conversation through OpenAI's GPT-Live.

## About the rest of these docs

The pages in this folder are the reference for the engine Guild runs on: its gateway, tools, plugins, model providers and configuration. The engine began as a fork of [OpenClaw](https://github.com/openclaw/openclaw) (MIT), so:

- Its command-line tool and packages still use the name `openclaw` (for example `openclaw doctor` or `openclaw/plugin-sdk`). Commands in these pages are written exactly as they run.
- Some engine features described here, such as chat-app channels, the phone apps and server installs, are not part of the Guild Mac app yet.
- Pages about OpenClaw's own history (lore, credits, why OpenClaw) are kept as they were.
