// Realtime voice provider rows for Settings > Voice: what each bundled
// provider needs, and a write-only field that saves its API key through the
// Gateway secret store. Saved keys are never read back or rendered.
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { For, Show, createSignal } from "solid-js";
import { SettingsRow, SettingsStatus } from "../../components/solid/settings-ui.tsx";
import { t } from "../../lib/reactive/i18n.ts";
import type { TalkRealtimeProviderOption } from "./talk.tsx";

export type TalkProviderKeySaveResult = { ok: true } | { ok: false; error: string };

export type TalkProviderKeyStatus = {
  kind: "ok" | "warn";
  label: string;
  /** False when this window cannot start a session with the provider. */
  runsHere: boolean;
};

const KNOWN_KEY_PROVIDERS = new Set(["openai", "google", "xai"]);

function knownProviderKey(providerId: string): string | null {
  return KNOWN_KEY_PROVIDERS.has(providerId) ? providerId : null;
}

/**
 * The browser falls back to a Gateway relay session when the configured
 * transport is unset or gateway-relay; any other transport needs a provider
 * that can open a browser session itself (see chat/talk/session.ts).
 */
export function talkProviderRunsHere(
  provider: Pick<TalkRealtimeProviderOption, "supportsBrowserSession">,
  transport: string | null,
): boolean {
  return provider.supportsBrowserSession === true || !transport || transport === "gateway-relay";
}

export function talkProviderKeyStatus(
  provider: TalkRealtimeProviderOption,
  transport: string | null,
): TalkProviderKeyStatus {
  const runsHere = talkProviderRunsHere(provider, transport);
  if (!runsHere) {
    return { kind: "warn", label: t("talkPage.keys.cannotRunHere"), runsHere };
  }
  if (provider.configured) {
    return { kind: "ok", label: t("talkPage.status.ready"), runsHere };
  }
  const known = knownProviderKey(provider.id);
  return {
    kind: "warn",
    label: known ? t(`talkPage.keys.needs.${known}`) : t("talkPage.keys.needs.generic"),
    runsHere,
  };
}

/** Secret store names this page writes start with this, e.g. TALK_REALTIME_PROVIDERS_GOOGLE_API_KEY_. */
export function talkProviderSecretPrefix(providerId: string): string {
  const id = providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return `TALK_REALTIME_PROVIDERS_${id || "PROVIDER"}_API_KEY_`;
}

/** A fresh secret store name for one save; `nonce` is any random string. */
export function talkProviderSecretName(providerId: string, nonce: string): string {
  const suffix = nonce
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, "")
    .slice(0, 12);
  return `${talkProviderSecretPrefix(providerId)}${suffix || "1"}`.slice(0, 128);
}

/** Raw `talk.realtime.providers` keys that belong to this provider. */
function providerEntryKeys(
  configObject: Record<string, unknown>,
  provider: Pick<TalkRealtimeProviderOption, "id" | "aliases">,
): string[] {
  const entries = asOptionalRecord(
    asOptionalRecord(asOptionalRecord(configObject.talk)?.realtime)?.providers,
  );
  if (!entries) {
    return [];
  }
  return [provider.id, ...(provider.aliases ?? [])].filter((key) =>
    Boolean(asOptionalRecord(entries[key])),
  );
}

/** Config map key to write the key under: the existing entry's spelling, else the id. */
export function talkProviderEntryKey(
  configObject: Record<string, unknown>,
  provider: Pick<TalkRealtimeProviderOption, "id" | "aliases">,
): string {
  return providerEntryKeys(configObject, provider)[0] ?? provider.id;
}

/** Whether config already carries a key (a SecretRef or a redacted value) for this provider. */
export function talkProviderHasSavedKey(
  configObject: Record<string, unknown>,
  provider: Pick<TalkRealtimeProviderOption, "id" | "aliases">,
): boolean {
  const entries = asOptionalRecord(
    asOptionalRecord(asOptionalRecord(configObject.talk)?.realtime)?.providers,
  );
  return providerEntryKeys(configObject, provider).some((key) => {
    const apiKey = asOptionalRecord(entries?.[key])?.apiKey;
    return apiKey !== undefined && apiKey !== null && apiKey !== "";
  });
}

function providerDescription(providerId: string): string | undefined {
  const known = knownProviderKey(providerId);
  return known ? t(`talkPage.keys.about.${known}`) : undefined;
}

type ProviderKeyRowProps = {
  provider: TalkRealtimeProviderOption;
  transport: string | null;
  savedKey: boolean;
  disabled: boolean;
  onSave: (provider: TalkRealtimeProviderOption, key: string) => Promise<TalkProviderKeySaveResult>;
};

function ProviderKeyRow(props: ProviderKeyRowProps) {
  const [draft, setDraft] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal(false);
  const status = () => talkProviderKeyStatus(props.provider, props.transport);
  const description = () =>
    [
      providerDescription(props.provider.id),
      status().runsHere
        ? undefined
        : t("talkPage.keys.cannotRunHereHint", { transport: props.transport ?? "" }),
    ]
      .filter(Boolean)
      .join(" ");
  const fieldLabel = () =>
    t(props.savedKey ? "talkPage.keys.replaceKey" : "talkPage.keys.addKey", {
      provider: props.provider.label,
    });
  const save = async () => {
    const value = draft();
    if (!value.trim() || busy()) {
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await props.onSave(props.provider, value);
      if (result.ok) {
        setDraft("");
        setSaved(true);
      } else {
        setError(result.error);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="talk-provider-key" data-talk-provider={props.provider.id}>
      <SettingsRow
        title={props.provider.label}
        description={description() || undefined}
        control={<SettingsStatus kind={status().kind} label={status().label} />}
      />
      <SettingsRow
        nested
        title={fieldLabel()}
        description={
          error() ??
          (saved()
            ? t("talkPage.keys.saved")
            : props.savedKey
              ? t("talkPage.keys.savedHint")
              : t("talkPage.keys.storeHint"))
        }
        role={error() ? "alert" : undefined}
        control={
          <form
            class="talk-provider-key__form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <input
              class="settings-input"
              type="password"
              name={`talk-${props.provider.id}-api-key`}
              aria-label={fieldLabel()}
              autocomplete="off"
              spellcheck={false}
              placeholder={t("talkPage.keys.placeholder")}
              value={draft()}
              disabled={props.disabled || busy()}
              onInput={(event) => {
                setDraft(event.currentTarget.value);
                setSaved(false);
              }}
            />
            <button
              type="submit"
              class="btn primary"
              disabled={props.disabled || busy() || !draft().trim()}
            >
              {busy() ? t("common.saving") : t("talkPage.keys.save")}
            </button>
          </form>
        }
      />
    </div>
  );
}

export function TalkProviderKeys(props: {
  providers: readonly TalkRealtimeProviderOption[];
  configObject: Record<string, unknown>;
  transport: string | null;
  disabled: boolean;
  onSave: ProviderKeyRowProps["onSave"];
}) {
  return (
    <Show when={props.providers.length > 0}>
      <SettingsRow title={t("talkPage.keys.title")} description={t("talkPage.keys.description")} />
      <For each={props.providers} keyed={(provider) => provider.id}>
        {(provider) => (
          <ProviderKeyRow
            provider={provider()}
            transport={props.transport}
            savedKey={talkProviderHasSavedKey(props.configObject, provider())}
            disabled={props.disabled}
            onSave={props.onSave}
          />
        )}
      </For>
    </Show>
  );
}
