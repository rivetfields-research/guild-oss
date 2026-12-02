# Guild for Mac download size

The voice-enabled test installer measured **230.2 MB**, down **55.7%** from the shipped 519.3 MB Guild 0.6.12 installer. The target was at most 259,663,743 bytes (half of the original). The build retains all 71 bundled extension directories and all 70 plugin manifests.

| Artifact | Shipped 0.6.12 | Voice-enabled test build |
| --- | ---: | ---: |
| Mac installer DMG | 519,327,487 bytes | 230,219,878 bytes |
| Auto-update ZIP | 391,255,498 bytes | 322,281,648 bytes |
| App file contents | 962,116,711 bytes | 782,832,410 bytes |
| Engine file contents | 615,645,244 bytes | 474,971,512 bytes |

The test used the compiled engine and desktop code from `52d099c6298b`, locally staged production dependencies, and an ad-hoc app signature. The production packer validated the engine tarball. The packaged engine registered the Guild speech, real-time transcription, and dictation providers. The update ZIP passed CRC verification. The image used an HFS+ test volume and ULMO compression. `hdiutil verify` passed, and its SHA-256 was `5498aa3441f8a06f97feaced93d476175f6ac2e8bfd200fffb647c10bb930b2f`. The release host still needs to build, sign, notarize and measure the final installer and exercise the packaged app on a supported Mac.

## Earlier pruning prototype

The initial 0.6.12 candidate had a **465.3 MB engine**, a **315.1 MB ZIP**, and a
**227.3 MB ULMO disk image**. The engine lost 150.3 MB of file content and the
ZIP was 19% smaller. These measurements precede the paid Mac voice integration described below.

## Baseline · November 23, 2026

The staged Guild 0.6.12 app contains a 698 MB engine. The shipped layout
already uses a production-only npm install. OpenClaw's distribution, Node,
and the CUA driver account for most of the engine's size.

The staged app is under `~/guild-deploy/release/dmg-root`. Its engine records
commit `8402c52560` and Node 26.13.1. Sizes below use decimal MB and
`du -sk` disk allocation, except where marked as file sizes. Nested rows
are included in their parent totals.

| Path or package | MB |
| --- | ---: |
| Guild.app | 1,045.3 |
| Electron frameworks | 263.8 |
| App-level universal CUA driver | 72.2 |
| Engine | 697.9 |
| ↳ Node executable (file size) | 146.5 |
| ↳ node_modules | 551.3 |
| ↳ openclaw | 322.2 |
| ↳ openclaw/dist | 278.8 |
| ↳ openclaw/dist/control-ui | 67.5 |
| ↳ openclaw/dist/worker-artifacts | 32.3 |
| ↳ openclaw/dist/extensions | 18.8 |
| ↳ openclaw/dist/plugin-sdk | 2.8 |
| ↳ openclaw/docs | 23.3 |
| ↳ openclaw/node_modules | 18.5 |
| ↳ @trycua/cua-driver-darwin-arm64 | 56.5 |
| ↳ npm | 16.8 |
| ↳ @mistralai/mistralai | 12.9 |
| ↳ openai | 12.1 |
| ↳ playwright-core | 11.8 |
| ↳ @esbuild/darwin-arm64 | 10.6 |
| ↳ highlight.js | 9.6 |
| ↳ @openclaw/* | 9.1 |
| ↳ @anthropic-ai/sdk | 6.9 |
| ↳ @google/genai | 6.3 |
| ↳ clawpdf | 5.6 |

The shipped 0.6.12 pair is 519.3 MB (UDZO DMG) and 391.3 MB (ZIP). The 0.6.12 staged app declares macOS
13.0 as its minimum. Its largest extension directories are IMAP (2.7 MB),
Workboard (1.8 MB), OpenAI (1.1 MB), and Azure Speech (1.0 MB).

## Before and after

| Measurement | Guild 0.6.12 baseline | Pruned candidate |
| --- | ---: | ---: |
| App files, logical bytes | 962.1 MB | 772.9 MB |
| Engine files, logical bytes | 615.6 MB | 465.3 MB |
| Engine folder, allocated on disk | 697.9 MB | 559.0 MB |
| Engine `node_modules`, logical bytes | 469.0 MB | 356.4 MB |
| Node executable | 146.5 MB | 108.8 MB |
| App-level CUA driver | 72.2 MB | 34.7 MB |
| ZIP made with `ditto -c -k --keepParent` | 391.3 MB | 315.1 MB |
| UDZO DMG | 519.3 MB | 321.8 MB estimated |
| ULFO DMG | — | 285.5 MB estimated |
| ULMO DMG | 287.6 MB | 227.3 MB estimated |

The candidate used a copy of the staged `8402c52560` engine, the revised
pruning function, and `package-mac.mjs` with the cached Electron 45.3.4 bundle
and CUA archive. The complete candidate ZIP passed CRC verification and
contained all 27,214 expected files and symlinks. The baseline ULMO number is
a conversion of the existing 0.6.12 disk image. The candidate DMG estimates
come from converting the same HFS+ image to each format. That image was made
with `hdiutil makehybrid` because the sandbox denied the release wrapper's
`hdiutil create -srcfolder` operation. The ULMO image passed `hdiutil verify`.

## What changed

- **Install cleanup runs at build time.** The npm install continues to use
  `--omit=dev` and disable dependency lifecycle scripts. Guild runs
  OpenClaw's own package finalizer in staging before pruning and removes the
  deleted paths from its package inventories. The `-mac1` engine version
  suffix lets existing Guild installs pick up the new package even if the
  engine source commit is unchanged.
- **Build and reference files.** The staging pass removes type declarations,
  source maps, third-party test and example folders, and general OpenClaw
  reference docs. Workspace templates, skill instructions, and license and
  notice files remain. OpenClaw falls back to online reference links without
  its local docs index.
- **UI and CUA copies.** The local Control UI server serves original assets
  when their optional Brotli and gzip copies are absent. Removing those
  copies saves 20.3 MB of file content and retains every original asset.
  The CUA plugin on macOS connects to the desktop app's daemon, so the
  engine can drop the separate 56.5 MB native SDK package. The app keeps the
  arm64 slice of its checksum-verified universal driver.
- **Native files.** Prebuild directories without an arm64 macOS slice are
  dropped. The packaged copy of Node is stripped with `strip -x` before
  signing. Its 39,023 defined external symbols matched the original, and
  the stripped Node loaded the engine's native dependencies during startup.

### Bundled extensions

The measured 0.6.12 prototype removed 52 extension directories. The integrated
packager preserves all extensions selected by the production engine build,
including Telegram, IMAP and companion pairing used by existing workspaces.
It also retains shared production dependencies, compiled engine chunks, Control
UI locales and worker archives.

The `guild-customer` extension supplies paid Talk transcription, audio dictation
and spoken replies through the Guild gateway. The packager checks its compiled
entry point and all three provider contracts before writing the engine version.

## Initial prototype verification

- The requested Node 26.13.1 `node --test` run in `apps/guild-electron`
  reported **131 passed and 5 failed**. Both new pruning tests passed.
  The baseline reported 129 passed and the same five failures. Two gateway
  tests and three CUA tests require local TCP or Unix sockets, which the
  sandbox denied with `EPERM`.
- An isolated candidate passed `openclaw --version` and config validation
  with a paid-workspace configuration generated by the desktop code.
  Plugin inspection loaded browser, CUA, memory, and both voice extensions.
  The packaged gateway started through initialization and reached the HTTP
  listener. The sandbox denied binding the local socket at the same point
  as the baseline.
- The packaged engine's embedded agent sent an OpenAI-compatible request to a
  synthetic Guild model gateway fixture and returned the fixture's streamed
  reply. A live Guild chat, browser session, microphone capture, CUA action,
  and scheduled worker run still need a release smoke test.
- Local package signing and `codesign --verify --deep --strict` passed.
  The arm64 CUA executable reported version 0.33.4. The candidate was built
  from cached release inputs. A fresh engine pack, Developer ID signing,
  notarization, and Gatekeeper validation remain release checks.

## Voice-enabled build verification

On the voice-enabled engine at `52d099c629`, the desktop suite on Node 26.13.1
reported 134 passing tests. The baseline passed 131 tests and had the same five
failures on local sockets. The regression runs production pruning and installed
plugin discovery against the Guild manifest, checks the paid workspace's Talk,
dictation and speech routes, and rejects an older manifest missing audio
dictation. The packaged voice check also passed against the compiled engine
from that revision.

## Release decisions

- **DMG format.** The installed `hdiutil` manual lists ULFO support starting
  with OS X 10.11 and ULMO with macOS 10.15. Guild declares macOS 13.0 as its
  minimum. ULMO was the smallest format tested and took 57 seconds to
  convert, compared with about 10 seconds for each alternative. The initial
  release used UDZO. The repository's Guild DMG command builds and verifies a
  ULMO image with a size limit. Attach and launch on macOS 13 remain release
  checks.
- **Download targets.** The ZIP entries for the Electron Framework
  executable and stripped Node alone total 127.1 MB compressed. With the
  CUA driver they total 139.3 MB, before the engine packages and other
  framework resources. Reaching 120 MB needs a change to the runtime or how
  it is distributed. A 150 MB DMG would need another 80.2 MB of compressed savings from the voice-enabled test image.
- **Compatibility.** Test upgrades with an existing channel and memory configuration on the final signed app. A release test should also confirm the reduced
  Node symbols give enough crash detail for support.

The sandbox denied writes to `~/guild-deploy/codex-build` and this worktree's
Git metadata. The report lives in `apps/guild-electron/size-REPORT.md`, and
the commits were recorded in temporary Git metadata for export.
