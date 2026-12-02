import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { isBrowserPanelAvailable } from "../../app/panel-availability.ts";
import { brandParams } from "../../app/theme-branding.ts";
import {
  bindBrowserRequestClient,
  listBrowserTabs,
  openBrowserTab,
  readBrowserSnapshot,
  readBrowserStatus,
} from "../../components/browser/browser-client.ts";
import { formatUiError } from "../../lib/format-error.ts";
import { projectGateway } from "../../lib/reactive/application.ts";
import { useApplication } from "../../lib/reactive/context.ts";
import { t } from "../../lib/reactive/i18n.ts";

const PUBLIC_PAGE = "https://example.com/";
const PROFILE = "openclaw";
const copy = (key: string) => t(`custodian.chief.${key}`, brandParams());
type Evidence = { title: string; url: string; snapshot: string; truncated: boolean };

/** A bounded human-triggered check through the existing browser owner, with no agent or config writes. */
export function ChiefBrowserCheck() {
  const context = useApplication();
  const gateway = projectGateway(context.gateway);
  const available = () => isBrowserPanelAvailable(gateway.read().snapshot);
  const connected = () => gateway.read().snapshot.phase === "connected";
  const [busy, setBusy] = createSignal(false);
  const [evidence, setEvidence] = createSignal<Evidence | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  let active: AbortController | undefined;
  let generation = 0;
  let disposed = false;
  let inFlight = false;
  let observedClient: typeof context.gateway.snapshot.client | undefined;
  let observedAccess: boolean | undefined;
  let targetId: string | undefined;
  // An open can time out after committing. Reconcile its new public tab before another open.
  let uncertainOpen: Set<string> | undefined;
  const invalidate = () => {
    generation += 1;
    active?.abort();
    active = undefined;
    inFlight = false;
    targetId = undefined;
    uncertainOpen = undefined;
    setBusy(false);
    setEvidence(null);
    setError(null);
  };
  createEffect(
    () => [gateway.read().snapshot.client, available()] as const,
    ([client, access]) => {
      if (client === observedClient && access === observedAccess) {
        return;
      }
      observedClient = client;
      observedAccess = access;
      invalidate();
    },
  );
  onCleanup(() => {
    disposed = true;
    generation += 1;
    active?.abort();
  });

  async function check() {
    const client = context.gateway.snapshot.client;
    if (!client || !available() || inFlight) {
      return;
    }
    inFlight = true;
    const epoch = ++generation;
    const abort = new AbortController();
    active = abort;
    const current = () =>
      !disposed &&
      generation === epoch &&
      !abort.signal.aborted &&
      context.gateway.snapshot.client === client &&
      isBrowserPanelAvailable(context.gateway.snapshot);
    const browser = bindBrowserRequestClient(client, { target: "host", profile: PROFILE }, current);
    const options = { signal: abort.signal, timeoutMs: 30_000 };
    setBusy(true);
    setEvidence(null);
    setError(null);
    try {
      const status = await readBrowserStatus(browser, options);
      if (!current()) {
        return;
      }
      const cdp = status.cdpUrl ? new URL(status.cdpUrl) : null;
      if (
        !status.enabled ||
        status.profile !== PROFILE ||
        status.driver !== "openclaw" ||
        status.engine !== "chromium" ||
        status.transport !== "cdp" ||
        status.attachOnly ||
        !cdp ||
        !["127.0.0.1", "[::1]", "localhost"].includes(cdp.hostname)
      ) {
        throw new Error(copy("managedRequired"));
      }
      const before = await listBrowserTabs(browser, options);
      if (!current()) {
        return;
      }
      let tab = before.tabs.find((item) => item.id === targetId && item.url === PUBLIC_PAGE);
      if (!tab && uncertainOpen) {
        const previousTabs = uncertainOpen;
        const candidates = before.tabs.filter(
          (item) => !previousTabs.has(item.id) && item.url === PUBLIC_PAGE,
        );
        if (candidates.length !== 1) {
          throw new Error(copy("uncertainOpen"));
        }
        tab = candidates[0];
      }
      if (!tab) {
        uncertainOpen = new Set(before.tabs.map((item) => item.id));
        tab = (await openBrowserTab(browser, PUBLIC_PAGE, options)) ?? undefined;
        if (!current()) {
          return;
        }
        if (!tab) {
          throw new Error(copy("missingTab"));
        }
      }
      targetId = tab.id;
      uncertainOpen = undefined;
      const snapshot = await readBrowserSnapshot(browser, tab.id, options);
      if (!current()) {
        return;
      }
      if (snapshot.blockedByDialog) {
        throw new Error(copy("dialogBlocked"));
      }
      if (new URL(snapshot.url).href !== PUBLIC_PAGE) {
        throw new Error(copy("pageChanged"));
      }
      const after = await listBrowserTabs(browser, options);
      if (!current()) {
        return;
      }
      const actual = after.tabs.find((item) => item.id === targetId);
      if (!after.running || actual?.url !== PUBLIC_PAGE || !actual.title.trim()) {
        throw new Error(copy("pageChanged"));
      }
      setEvidence({
        title: actual.title,
        url: snapshot.url,
        snapshot: snapshot.snapshot,
        truncated: snapshot.truncated,
      });
    } catch (cause) {
      if (current()) {
        setError(formatUiError(cause));
      }
    } finally {
      if (current()) {
        inFlight = false;
        active = undefined;
        setBusy(false);
      }
    }
  }

  return (
    <section class="custodian__browser-check custodian__column" aria-label={copy("browserTitle")}>
      <div>
        <h2>{copy("browserTitle")}</h2>
        <p>{copy("browserBody")}</p>
      </div>
      <Show when={connected()} fallback={<p role="status">{copy("gatewayRequired")}</p>}>
        <Show when={available()} fallback={<p role="status">{copy("browserUnavailable")}</p>}>
          <button class="btn primary" type="button" disabled={busy()} onClick={() => void check()}>
            {busy() ? copy("reading") : evidence() ? copy("readAgain") : copy("readPage")}
          </button>
        </Show>
      </Show>
      <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
      <Show when={evidence()}>
        {(result) => (
          <div class="custodian__browser-evidence" role="status">
            <strong>{copy("readVerified")}</strong>
            <p>{result().title}</p>
            <a href={result().url} target="_blank" rel="noreferrer">
              {result().url}
            </a>
            <details>
              <summary>{copy("evidence")}</summary>
              <pre>{result().snapshot}</pre>
              <Show when={result().truncated}>
                <p>{copy("truncated")}</p>
              </Show>
            </details>
          </div>
        )}
      </Show>
      <small>{copy("boundary")}</small>
    </section>
  );
}
