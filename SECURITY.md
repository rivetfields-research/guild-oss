# Security

## Reporting a problem

Please don't report security problems in public issues.

Use GitHub's private vulnerability reporting on this repository ("Report a vulnerability" under the Security tab), or email security@rivetfields.com.

Tell us:

- what you found, and the version or commit you tested
- the steps to reproduce it
- what an attacker could do with it

We'll reply within 3 working days, and we'll tell you when a fix ships. If you'd like credit, we'll name you in the release notes.

## What's in scope

- the Guild desktop app (`apps/guild-electron`)
- the agent engine, extensions and workspace UI in this repository

Problems in OpenClaw itself should also go to the [OpenClaw project](https://github.com/openclaw/openclaw/security).

## How Guild handles your keys

- API keys and subscription tokens are stored on your computer, in the engine's auth store. They're never sent to Rivetfields.
- Guild has no server of its own. Model calls go straight from your computer to the provider you connected.
- Computer and browser control need macOS Accessibility and Screen Recording permissions, which you grant yourself and can revoke at any time in System Settings.
