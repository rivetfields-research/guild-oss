# Guild: your Chief of Staff

[![CI](https://github.com/rivetfields-research/guild-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/rivetfields-research/guild-oss/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/rivetfields-research/guild-oss)](../../releases/latest)
[![Platform: macOS Apple Silicon](https://img.shields.io/badge/platform-macOS%20Apple%20Silicon-lightgrey)](#download)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

Guild gives you a Chief of Staff that lives on your computer. Tell it what you need, in chat or out loud. It plans the work, hands pieces to workers it sets up for the job, runs things on a schedule, and uses your browser and apps when you allow it. You stay in charge of the decisions that matter.

It runs on the models you already have: sign in with a subscription you already pay for, paste an API key, or use a model running on your own machine. Guild has no account and no server of its own. Your conversations, files and keys stay on your computer.

<!-- Demo video: when it's ready, upload the .mp4 (drag it into GitHub's editor here), then point the poster link below at the video's URL. -->
[![Watch the Guild demo](.github/assets/guild-demo-poster.png)](../../releases/latest)

## What it does

- **Chief of Staff.** One agent you talk to. It plans the work and keeps the important decisions with you.
- **Workers.** The Chief can create workers for a job, each with its own instructions, tools and model.
- **Schedules.** Run a task once later ("tomorrow at 9") or on a repeat.
- **Computer and browser control.** On macOS, after you grant Accessibility and Screen Recording, Guild can drive a browser and apps. You can watch the cursor and stop it at any time.
- **Voice.** Spoken replies use your Mac's built-in voice. With [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and a speech model installed (`brew install whisper-cpp`, plus a `ggml-*.bin` model in `/opt/homebrew/share/whisper-cpp`), dictation and Talk turn your speech into text on your Mac. Signed in with ChatGPT, Talk can also hold a live spoken conversation through OpenAI's GPT-Live.
- **Local first.** Your workspace, conversations and keys stay on your computer.

## Models you can connect

| Kind                           | Providers                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Subscriptions you already have | ChatGPT (Codex sign-in), Claude, GitHub Copilot, OpenRouter                                              |
| API keys                       | OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, Mistral, DeepSeek, xAI, Azure (AI Foundry), and more |
| Local models                   | Ollama, LM Studio                                                                                        |

You can connect more than one provider and pick a default. You can change either later in Settings.

## Download

| Platform             | File                            | Status                        |
| -------------------- | ------------------------------- | ----------------------------- |
| macOS, Apple Silicon | `Guild-<version>-arm64.dmg`     | Supported                     |
| macOS, Intel         | Build from source               | Not tested yet                |
| Windows x64          | Build from source               | Not tested yet                |

Downloads are on the [Releases](../../releases) page.

## First run

1. Open Guild and choose how to connect a model: sign in with a subscription, paste an API key, or use a local model. Guild picks a default model for you; change it any time in Guild > Accounts and Models.
2. On macOS, grant Accessibility and Screen Recording if you want Guild to control your computer. You can skip this and turn it on later.
3. Start talking to your Chief of Staff.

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

Questions go in [Discussions](../../discussions); bugs go in [Issues](../../issues). More in [SUPPORT.md](SUPPORT.md).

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
