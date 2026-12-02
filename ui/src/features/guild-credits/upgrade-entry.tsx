import { createEffect, onCleanup, Show } from "solid-js";
import { Icon } from "../../components/solid/icon.tsx";
import { pickerWanted, plansForSale, useGuildCredits } from "./credits.ts";

/**
 * "Choose a plan" in the sidebar footer: only on a Guild cloud workspace with no plan while
 * the server sells plans. It opens Settings → Usage, where the plan cards are. Mounted for the
 * life of the shell, its usage reader also settles a `#upgrade=<plan>` intent on any route, and
 * opens Usage for `#upgrade=plans`.
 */
export function GuildUpgradeEntry(props: { onChoose?: () => void }) {
  const reader = useGuildCredits();
  onCleanup(reader.stop);
  // Each `#upgrade=plans` (counted, so a second one still opens it) opens Usage.
  let seen = pickerWanted();
  createEffect(pickerWanted, (count) => {
    if (count !== seen) {
      seen = count;
      props.onChoose?.();
    }
  });
  return (
    <Show when={plansForSale(reader.credits())}>
      <openclaw-tooltip prop:content="Choose a plan">
        <button
          type="button"
          class="guild-upgrade-entry"
          aria-label="Choose a plan"
          onClick={() => props.onChoose?.()}
        >
          <Icon name="zap" />
        </button>
      </openclaw-tooltip>
    </Show>
  );
}
