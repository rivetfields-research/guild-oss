// Which computer a Guild build is for. build-engine.mjs and the packaging scripts read
// GUILD_TARGET_PLATFORM and GUILD_TARGET_ARCH; with neither set they build for Apple Silicon,
// exactly as the release build always has.
//
// Only the Apple Silicon build is signed and released. The Intel Mac and Windows builds are
// unsigned and come from CI (.github/workflows/build-platforms.yml).

export const DEFAULT_TARGET = Object.freeze({ platform: "darwin", arch: "arm64" });

// From https://nodejs.org/dist/v26.13.1/SHASUMS256.txt. build-engine.mjs checks the download
// against both this pin and the official list.
export const NODE_SHA256 = Object.freeze({
  "darwin-arm64": "aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735",
  "darwin-x64": "82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f",
  "win32-x64": "e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7",
});

export const targetKey = ({ platform, arch }) => `${platform}-${arch}`;

/** The target named by the environment, or Apple Silicon. Unknown targets stop the build. */
export function buildTarget(env = process.env) {
  const platform = env.GUILD_TARGET_PLATFORM?.trim() || DEFAULT_TARGET.platform;
  const arch = env.GUILD_TARGET_ARCH?.trim() || DEFAULT_TARGET.arch;
  const target = { platform, arch };
  if (!Object.hasOwn(NODE_SHA256, targetKey(target))) {
    throw new Error(
      `Unsupported build target ${targetKey(target)} (supported: ${Object.keys(NODE_SHA256).join(", ")})`,
    );
  }
  return target;
}

/**
 * The official Node.js download for a target, and where its executable and npm sit once the
 * archive is unpacked (macOS: bin/node and lib/node_modules; Windows: node.exe at the top).
 */
export function nodeDistribution(target, version) {
  const windows = target.platform === "win32";
  const name = `node-v${version}-${windows ? "win" : target.platform}-${target.arch}`;
  const file = `${name}.${windows ? "zip" : "tar.gz"}`;
  return {
    name,
    file,
    url: `https://nodejs.org/dist/v${version}/${file}`,
    sha256: NODE_SHA256[targetKey(target)],
    node: windows ? "node.exe" : "bin/node",
    npmCli: windows ? "node_modules/npm/bin/npm-cli.js" : "lib/node_modules/npm/bin/npm-cli.js",
    // Where the engine keeps Node.js (version.json's nodePath).
    enginePath: windows ? "node/node.exe" : "node/bin/node",
  };
}

/**
 * The prebuilds/<platform>-<arch> folders a target keeps. A folder can name several
 * architectures (darwin-x64+arm64); it stays when one of them is the target's.
 */
export function prebuildFolderPattern(target = DEFAULT_TARGET) {
  const arch = target.arch.replace(/[^a-z0-9]/gu, "");
  return new RegExp(`^${target.platform}-(?:[a-z0-9]+\\+)*${arch}(?:\\+[a-z0-9]+)*$`, "u");
}

/** The engine's version suffix. Apple Silicon keeps its historical "-mac1". */
export function engineSuffix(target) {
  if (target.platform === "darwin" && target.arch === "arm64") return "mac1";
  return `${target.platform === "darwin" ? "mac" : "win"}-${target.arch}-1`;
}
