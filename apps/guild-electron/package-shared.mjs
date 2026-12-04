// What package-mac.mjs and package-win.mjs share.
import { readFileSync } from "node:fs";
import path from "node:path";

/** Files in this folder that are for building and testing, not for the packaged app. */
export const packagedFilesIgnore = [
  /^\/out($|\/)/,
  /^\/build-engine($|\/)/,
  /^\/build-engine\.(mjs|log)$/,
  /^\/build($|\/)/,
  /^\/node_modules($|\/)/,
  /\.test\.mjs$/,
  /^\/package-(mac|win|shared)\.mjs$/,
  /^\/build-target\.mjs$/,
  /^\/smoke-test\.mjs$/,
  /^\/entitlements\.(mac|engine)\.plist$/,
  /^\/README\.md$/,
  /^\/size-REPORT\.md$/,
];

/**
 * Stops packaging an engine built for another computer. Engines from before build targets
 * existed say nothing and are Apple Silicon.
 */
export function checkEngineTarget(engineDirectory, target) {
  let info;
  try {
    info = JSON.parse(readFileSync(path.join(engineDirectory, "version.json"), "utf8"));
  } catch {
    return; // No engine (GUILD_ALLOW_NO_ENGINE=1).
  }
  const platform = info.platform ?? "darwin";
  const arch = info.arch ?? "arm64";
  if (platform !== target.platform || arch !== target.arch) {
    throw new Error(
      `The staged engine is for ${platform}-${arch}, not ${target.platform}-${target.arch}. Run build-engine.mjs with the same GUILD_TARGET_PLATFORM and GUILD_TARGET_ARCH.`,
    );
  }
}
