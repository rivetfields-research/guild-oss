import { PRODUCT_NAME } from "../../../src/shared/product-name.js";

/**
 * Guild build presentation switches. They change what the Control UI shows, never the
 * engine: the system-agent backend (`openclaw.chat`, approvals, operations) stays as is.
 */
export const guildPresentation = {
  /**
   * One Chief of Staff. The sidebar header button opens the Chief's normal main chat
   * (model picker, effort, Talk, details and history) instead of the separate
   * system-agent screen. Worker and settings changes still reach the system agent through
   * the `openclaw` delegate tool, and their approvals show inline in that chat.
   */
  oneChief: (): boolean => PRODUCT_NAME === "Guild",
  /**
   * Hide the "CLI agents" model section and the native CLI start screen unless a connected
   * host can actually start a native CLI.
   */
  hideNativeCliAgents: (): boolean => PRODUCT_NAME === "Guild",
  /**
   * Hide the engine's own chrome that Guild does not offer: its self-updater (Guild for Mac
   * updates the engine), device pairing, OpenClaw's companion apps, the developer busyness
   * overlay and the build-commit footer.
   */
  hideEngineChrome: (): boolean => PRODUCT_NAME === "Guild",
  /** The short model picker is the default for Guild. */
  simpleModelPickerByDefault: (): boolean => PRODUCT_NAME === "Guild",
};

/** The desktop workspace preload exposes its bridge before the workspace starts. */
export function isGuildDesktopWorkspace(scope: unknown = globalThis): boolean {
  return (scope as { guildApp?: unknown } | null)?.guildApp !== undefined;
}

/**
 * Whether a model picker shows the short list: `ui.prefs.simpleModelPicker`, or the Guild
 * default. Every picker (existing chats and the new-session composer) reads it here.
 */
export function resolveSimpleModelPicker(
  settings: { simpleModelPicker?: boolean } | null | undefined,
): boolean {
  return settings?.simpleModelPicker === true || guildPresentation.simpleModelPickerByDefault();
}
