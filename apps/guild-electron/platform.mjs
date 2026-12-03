/**
 * What this copy of Guild can do on the computer it runs on.
 *
 * Guild was built for macOS. On Windows (and when run from source on Linux) the Mac-only
 * parts turn off instead of failing:
 *  - computerControl: the CUA driver, Screen Recording and Accessibility (macOS only).
 *  - deviceEngine:    the engine Guild sets up and starts itself. Its launcher is a POSIX shell
 *                     script and its copy uses ditto, so it is macOS only for now.
 *  - macVoice:        Read aloud with macOS `say`.
 *  - localWhisper:    whisper.cpp from Homebrew (/opt/homebrew, /usr/local).
 *  - appUpdates:      installing updates. The published feed is for Apple Silicon Macs
 *                     installed in /Applications; everything else links to the releases page.
 *  - stayOpenWithoutWindows: the Mac convention of staying in the Dock with no window open.
 */
export function platformFeatures(platform = process.platform, arch = process.arch) {
  const mac = platform === "darwin";
  return {
    computerControl: mac,
    deviceEngine: mac,
    macVoice: mac,
    localWhisper: mac,
    appUpdates: mac && arch === "arm64",
    stayOpenWithoutWindows: mac,
  };
}

/**
 * Whether an app installed at `appPath` may install updates: a packaged Apple Silicon Mac copy
 * in /Applications.
 */
export function canInstallUpdates({ appPath, packaged, platform = process.platform, arch = process.arch }) {
  return Boolean(packaged && platformFeatures(platform, arch).appUpdates && appPath?.startsWith("/Applications/"));
}

/**
 * A regular file this user owns and no one else can change (from lstat). Windows has no owner
 * uid or POSIX mode bits; there the file must simply be a regular file, not a link, and it
 * lives in the user's own profile folder, which Windows keeps private to them.
 */
export function isPrivateFile(info, { platform = process.platform, uid = process.getuid?.() } = {}) {
  if (!info.isFile() || info.isSymbolicLink?.()) return false;
  if (platform === "win32") return true;
  return info.uid === uid && (info.mode & 0o022) === 0;
}
