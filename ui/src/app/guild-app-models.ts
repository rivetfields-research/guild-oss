import { createSignal } from "solid-js";

/** A provider Guild for Mac can connect from the model picker. */
export type GuildConnectableProvider = "claude" | "chatgpt";

type GuildAppModelsBridge = {
  canConnect: () => Promise<boolean>;
  connect: (provider: GuildConnectableProvider) => void;
};

/** `window.guildApp.models` from Guild for Mac's workspace preload, when present and well formed. */
function bridge(): GuildAppModelsBridge | undefined {
  const models = (globalThis as { guildApp?: { models?: Partial<GuildAppModelsBridge> } }).guildApp
    ?.models;
  return typeof models?.connect === "function" && typeof models.canConnect === "function"
    ? (models as GuildAppModelsBridge)
    : undefined;
}

const [available, setAvailable] = createSignal(false, { ownedWrite: true });
let asked = false;

/**
 * The workspace main process enables these shortcuts for Guild's managed engine.
 * The first read starts the capability check.
 */
export function deviceModelConnectAvailable(): boolean {
  if (!asked) {
    asked = true;
    const models = bridge();
    if (models) {
      void models.canConnect().then(
        (value) => setAvailable(value === true),
        () => setAvailable(false),
      );
    }
  }
  return available();
}

/** Opens Guild for Mac's "Connect a model" step for that provider. */
export function connectDeviceModels(provider: GuildConnectableProvider): void {
  bridge()?.connect(provider);
}

export function resetDeviceModelConnectForTests(): void {
  asked = false;
  setAvailable(false);
}

const CLAUDE_PROVIDERS = new Set(["anthropic", "claude-cli"]);
const CHATGPT_PROVIDERS = new Set(["openai", "openai-codex"]);

/**
 * Which "Add … models" rows the picker shows: Claude when no usable Claude model is listed,
 * then ChatGPT when no usable OpenAI model is.
 */
export function missingConnectableProviders(
  options: readonly { provider: string; disabled?: boolean }[],
): GuildConnectableProvider[] {
  const usable = (providers: ReadonlySet<string>) =>
    options.some((option) => !option.disabled && providers.has(option.provider.toLowerCase()));
  return [
    ...(usable(CLAUDE_PROVIDERS) ? [] : (["claude"] as const)),
    ...(usable(CHATGPT_PROVIDERS) ? [] : (["chatgpt"] as const)),
  ];
}
