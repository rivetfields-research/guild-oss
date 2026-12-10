# Guild: your Chief of Staff

[![CI](https://github.com/rivetfields-research/guild-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/rivetfields-research/guild-oss/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/rivetfields-research/guild-oss)](../../releases/latest)
[![Platform: macOS Apple Silicon](https://img.shields.io/badge/platform-macOS%20Apple%20Silicon-lightgrey)](#download)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

Guild is a Chief of Staff on your Mac that runs AI workers, schedules and channels for you. Your chats and files stay on your Mac.

**[Download Guild for Mac](https://github.com/rivetfields-research/guild-oss/releases/latest)** (Apple Silicon). Open the latest release and download the `.dmg` file under Assets. Guild is free.

[![Guild on a Mac](.github/assets/guild-demo-poster.png)](https://github.com/rivetfields-research/guild-oss/releases/latest)

**Coming soon:** Intel Macs ([#4](https://github.com/rivetfields-research/guild-oss/issues/4)), Windows ([#5](https://github.com/rivetfields-research/guild-oss/issues/5)) and Linux ([#86](https://github.com/rivetfields-research/guild-oss/issues/86)).

## Requirements

- A Mac with Apple Silicon (M1 or later).
- macOS 13.5 (Ventura) or later.
- One way to reach a model:
  - a ChatGPT or Claude subscription you already pay for (you sign in from Guild), or
  - a model running on your Mac with [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai), or
  - an API key from a provider such as OpenAI, Anthropic, Google Gemini or OpenRouter.

There is no Guild account and no Guild server. You don't need Terminal to get started.

## What it can do

- **Chief of Staff.** One agent you talk to. It plans the work and keeps the important decisions with you.
- **Workers.** The Chief sets up workers for a job, each with its own instructions, tools and model.
- **Schedules.** Run a task once later ("tomorrow at 9") or on a repeat. They show under Automations.
- **Telegram and other channels.** Message your Chief from your phone. In Settings > Channels, "Set up for me" has the Chief create the Telegram bot for you.
- **Gmail, Calendar and Drive.** Connect your Google account from Guild > Accounts and Models so the Chief can read your inbox and calendar.
- **Morning catch-up.** Ask "what did I miss" or "catch me up" for one short message: what workers finished, what failed, what's waiting on you, and what runs later today.
- **Open loops.** When you say "I'll send the deck Friday", the Chief offers to track it and can remind you before it's due.
- **Voice.** Hear replies in your Mac's built-in voice. Dictation on the Mac needs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`brew install whisper-cpp`); Settings > Voice shows what's missing and can download the speech model. Signed in with ChatGPT, Talk can also hold a live spoken conversation.
- **Computer and browser control.** After you allow Screen Recording and Accessibility, the Chief can use a browser and apps for you. You can watch it and stop it at any time.
- **Updates.** Guild checks this repository's releases and offers to restart into a new version.

New here? Read [your first 5 minutes with Guild](docs/first-5-minutes.md). What leaves your Mac, and when, is in [Privacy](docs/privacy.md).

## Models you can connect

| Kind                           | Providers                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Subscriptions you already have | ChatGPT (Codex sign-in), Claude, GitHub Copilot, OpenRouter                                              |
| API keys                       | OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, Mistral, DeepSeek, xAI, Azure (AI Foundry), and more |
| Local models                   | Ollama, LM Studio                                                                                        |

You can connect more than one provider and pick a default. You can change either later in Guild > Accounts and Models.

## Download

| Platform             | File                        | Status                                                                                         |
| -------------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| macOS, Apple Silicon | `Guild-<version>-arm64.dmg` | Supported. [Latest release](https://github.com/rivetfields-research/guild-oss/releases/latest) |
| macOS, Intel         | Build from source           | Coming soon ([#4](https://github.com/rivetfields-research/guild-oss/issues/4))                 |
| Windows x64          | Build from source           | Coming soon ([#5](https://github.com/rivetfields-research/guild-oss/issues/5))                 |
| Linux                | None yet                    | Coming soon ([#86](https://github.com/rivetfields-research/guild-oss/issues/86))               |

## First run

1. Open the `.dmg` and drag Guild to Applications. Open Guild from Applications.
2. Choose how to connect a model: sign in with a subscription, paste an API key, or use a local model. Guild picks a default model for you; change it any time in Guild > Accounts and Models.
3. Guild asks for Screen Recording and Accessibility if you want it to control your computer. You can skip this and turn it on later from the Guild menu.
4. Start talking to your Chief of Staff.

The full walk-through is in [docs/first-5-minutes.md](docs/first-5-minutes.md).

## Build from source

You need Node 24.16+ or 26.1+ and pnpm 12.

```bash
git clone https://github.com/rivetfields-research/guild-oss.git
cd guild-oss
pnpm install
pnpm build
```

Run the Mac app from source:

```bash
cd apps/guild-electron
npm ci
npm start
```

Package an unsigned Mac app. Stage the engine first (see `apps/guild-electron/README.md`). For an Intel Mac, set `GUILD_TARGET_ARCH=x64` for both commands and run them on an Intel Mac:

```bash
cd apps/guild-electron
node build-engine.mjs --source ../..
npm run package:mac
```

For Windows x64, run the same steps on Windows with `GUILD_TARGET_PLATFORM=win32` and `GUILD_TARGET_ARCH=x64`, and `node package-win.mjs` instead of `npm run package:mac`. It makes an unsigned zipped app folder in `apps/guild-electron/out`. The "Build platforms" workflow does both on GitHub's runners.

Signing and notarization are optional. They're turned on by setting `GUILD_MAC_SIGN_IDENTITY` and the Apple notary variables described in `apps/guild-electron/README.md`.

## Repository layout

| Path                         | What it is                          |
| ---------------------------- | ----------------------------------- |
| `apps/guild-electron`        | The Guild desktop app (Electron)    |
| `src`, `packages`            | The agent engine                    |
| `extensions`                 | Model providers, tools and channels |
| `ui`                         | The workspace interface             |
| `skills`, `custodian-skills` | Built-in skills                     |
| `docs`                       | Engine documentation                |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports and pull requests are welcome.

## Getting help

Questions go in [Discussions](../../discussions); bugs go in [Issues](../../issues). In the app, Help > Report a Problem… opens a bug report with your Guild version filled in. More in [SUPPORT.md](SUPPORT.md).

## Security

Please don't open public issues for security problems. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

## Credits

Guild's engine began as a fork of [OpenClaw](https://github.com/openclaw/openclaw) (MIT). Its copyright notice is kept in LICENSE.

## Contributors

- Jonathan Muhire ([@Jonathan-321](https://github.com/Jonathan-321))
- Livingstone Rwagatare ([@Rwagatare](https://github.com/Rwagatare))
- Abdulkarim Mugisha ([@abdulkarim-mugisha](https://github.com/abdulkarim-mugisha))
