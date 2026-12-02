import { onCleanup, Show } from "solid-js";
import { pathForRoute } from "../../app-route-paths.ts";
import { useGuildCredits } from "./credits.ts";

/** One quiet line above the message box, only when usage runs low or the safety limit hits. */
// Usage exists only on a Guild cloud workspace, which is served under /app.
function openPlan() {
  history.pushState(null, "", pathForRoute("usage", "/app"));
  dispatchEvent(new PopStateEvent("popstate"));
}

export function GuildCreditNudge() {
  const reader = useGuildCredits();
  onCleanup(reader.stop);
  return (
    <Show when={reader.credits()?.nudge}>
      {(text) => (
        <div class="guild-credit-nudge" role="status">
          <span>{text()}</span>
          <button type="button" class="guild-credit-nudge__link" onClick={openPlan}>
            {reader.credits()?.topUp ? "Top up" : "See plan"}
          </button>
        </div>
      )}
    </Show>
  );
}
