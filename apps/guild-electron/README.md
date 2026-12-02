# Guild desktop for Apple Silicon

Guild opens directly to **Connect the AI you already use**. Connect an existing model
subscription, paste a provider API key, or select a model running in Ollama or LM
Studio on this Mac. You can connect multiple providers before choosing the default
model. Guild offers the macOS permissions for computer control before opening the
workspace.

Use **Guild → Accounts and Models…** to see or remove saved connections, connect
another provider, or change the default model. Opening it keeps the local engine
running. Signing out of everything starts setup again and keeps your workspace,
conversations, and workers.
Read aloud and spoken Talk replies use the Mac's voice. Dictation and Talk
use a connected transcription provider, including a compatible ChatGPT subscription
or OpenAI API key.

## Run from source

Use an Apple Silicon Mac with Node.js, pnpm and the project's build dependencies
already available. Build the engine and workspace UI from the repository root, then
stage the desktop's copy of the engine and start Electron.

```sh
pnpm build
cd apps/guild-electron
node build-engine.mjs --source ../..
./node_modules/.bin/electron .
```

Install the Electron app's development dependencies in this directory with `npm ci`
if they haven't been set up. The engine build uses the staged Node.js runtime for its
own private production install and verifies the downloaded runtime against pinned
and official checksums.

For a fresh development profile, launch with a temporary data directory.

```sh
GUILD_DESKTOP_DATA_ROOT="$(mktemp -d)" ./node_modules/.bin/electron .
```

Run the desktop tests with `node --test` from `apps/guild-electron`. Use the Node
binary in `build-engine/cache/node-v*/bin/` when the engine has already been staged.

## Package the app

After staging the engine, run `npm run package:mac` in this directory to create
`out/Guild-darwin-arm64/Guild.app`. The bundle identifier is `com.rivetfields.guild`.
Set `GUILD_MAC_SIGN_IDENTITY` to a Developer ID Application identity for a
distributable signature. The packager signs the engine and computer-control helper
before signing the app. Notarize and staple distribution builds.

To configure updates, pass `GUILD_UPDATE_FEED` as the HTTPS URL of a macOS update
JSON feed when packaging. An installed, signed copy in `/Applications` checks that
feed. If the feed is unset, `GUILD_RELEASES_URL` can point **Check for Updates…**
to the GitHub releases page. If both are unset, packaging leaves updates off and
omits the menu item.

Run `npm run package:dmg` after packaging to create `dist/Guild-<version>.dmg` in
the repository root. Use `npm run package:dmg -- "/absolute/path/Guild.dmg"` for a
custom destination. The command verifies the disk image and checks its size before
replacing the output file.

## Workspace data

The app ships a local engine and sets up its workspace on the Mac. The managed
engine listens on loopback only and uses a randomly generated token. Updating the
engine keeps its state folder, including sign-ins and conversations. On Macs with
16 GiB of memory or less, the managed engine uses Node.js memory saver mode.

To use an existing local Gateway, put `local-workspace.json` in the app's data
folder (`~/Library/Application Support/guild-desktop/`) with this shape.

```json
{ "configPath": "/absolute/path/to/openclaw.json", "start": "/absolute/path/to/launcher.sh" }
```

Both files must belong to the user and be writable by the user alone. Guild reads
the token from the Gateway config when it opens the workspace. If the Gateway is
stopped, Guild runs the optional `start` launcher and waits for it to become ready.
