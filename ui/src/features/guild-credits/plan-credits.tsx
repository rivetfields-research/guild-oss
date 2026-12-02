import { createSignal, For, onCleanup, Show } from "solid-js";
import {
  GUILD_PLANS,
  type GuildCredits,
  type GuildPlanKey,
  type GuildPlanOffer,
  openGuildBillingPortal,
  planPoints,
  plansForSale,
  startGuildPlan,
  startGuildTopUp,
  useGuildCredits,
} from "./credits.ts";

/**
 * The plan cards to show. A server that lists plans: its items when on sale, else the approved
 * plans, disabled ("Coming soon"). An older server: its single Pro offer. There is no free
 * Guild Cloud plan.
 */
export function pickerPlans(
  view: GuildCredits,
): { items: readonly GuildPlanOffer[]; sold: boolean } | undefined {
  if (view.plans) {
    return view.plans.available && view.plans.items.length
      ? { items: view.plans.items, sold: !view.pro }
      : { items: GUILD_PLANS, sold: false };
  }
  if (view.proOffer) {
    const offer = view.proOffer;
    return {
      items: [
        { key: "pro", name: "Pro", price: offer.price, credit: offer.credit, recommended: true },
      ],
      sold: true,
    };
  }
  return undefined;
}

/** Guild Cloud's plan cards: each starts its own plan's checkout. */
export function GuildPlanPicker(props: {
  view: GuildCredits;
  onChoose: (plan: GuildPlanKey | undefined) => void;
}) {
  const shown = () => pickerPlans(props.view);
  return (
    <Show when={shown()}>
      {(picker) => (
        <div class="guild-plan__picker" aria-label="Guild plans">
          <For each={picker().items}>
            {(item) => {
              const current = () => props.view.pro && props.view.planKey === item.key;
              return (
                <div
                  class={[
                    "guild-plan__card",
                    { "guild-plan__card--recommended": item.recommended },
                  ]}
                  data-plan={item.key}
                >
                  <p class="guild-plan__card-title">
                    {item.name}
                    <Show when={item.recommended}>
                      <span class="guild-plan__badge">Recommended</span>
                    </Show>
                  </p>
                  <p class="guild-plan__card-price">
                    {item.price} <span>/ month</span>
                  </p>
                  <ul class="guild-plan__pro-points">
                    <For each={planPoints(item)}>{(point) => <li>{point}</li>}</For>
                  </ul>
                  <button
                    class={["btn btn--sm", { primary: picker().sold }]}
                    type="button"
                    disabled={!picker().sold}
                    onClick={() =>
                      // An older server's lone Pro offer is subscribed to without a plan key.
                      props.onChoose(props.view.plans ? item.key : undefined)
                    }
                  >
                    {current()
                      ? "Current plan"
                      : picker().sold || props.view.pro
                        ? `Get ${item.name}`
                        : "Coming soon"}
                  </button>
                </div>
              );
            }}
          </For>
        </div>
      )}
    </Show>
  );
}

/** "Plan & usage" at the top of Settings → Usage, on a Guild cloud workspace only. */
export function GuildPlanCredits() {
  const reader = useGuildCredits();
  onCleanup(reader.stop);
  const [note, setNote] = createSignal("");
  // A workspace with no plan sees the plans at once; a subscribed one opens them.
  const [opened, setOpened] = createSignal<boolean | undefined>(undefined);
  const open = async (start: () => Promise<boolean>, done: string) => {
    setNote("");
    const started = await start();
    setNote(started ? done : "Couldn't open the page. Try again in a moment.");
  };
  const addCredit = () =>
    open(startGuildTopUp, "Finish the payment in your browser. Your usage updates here.");
  const choose = (plan: GuildPlanKey | undefined) =>
    open(() => startGuildPlan(plan), "Finish signing up in your browser. Your plan updates here.");
  const managePlan = () =>
    open(openGuildBillingPortal, "Manage your plan in your browser. Changes show here.");
  return (
    <Show when={reader.credits()}>
      {(view) => {
        const pickerOpen = () => opened() ?? !view().pro;
        return (
          <section class="guild-plan" aria-label="Plan and usage">
            <div class="guild-plan__head">
              <div>
                <h2 class="guild-plan__title">Plan &amp; usage</h2>
                <p class="guild-plan__plan">{view().plan}</p>
              </div>
              <div class="guild-plan__actions">
                <Show when={pickerPlans(view())}>
                  <button
                    class="btn btn--sm"
                    type="button"
                    aria-expanded={pickerOpen() ? "true" : "false"}
                    onClick={() => setOpened(!pickerOpen())}
                  >
                    {view().pro ? "Change plan" : plansForSale(view()) ? "Choose a plan" : "Plans"}
                  </button>
                </Show>
                <Show when={view().pro}>
                  <button class="btn btn--sm" type="button" onClick={() => void managePlan()}>
                    Manage plan
                  </button>
                </Show>
                <Show when={view().topUp}>
                  {(pack) => (
                    <button
                      class="btn btn--sm primary"
                      type="button"
                      onClick={() => void addCredit()}
                    >
                      Add {pack().credit} of usage
                    </button>
                  )}
                </Show>
              </div>
            </div>
            <p class="guild-plan__left" aria-label={view().summary}>
              <strong>{view().left}</strong> left
              <Show when={view().tokensUsed}>
                {(tokens) => <span>· {tokens()} tokens used this month</span>}
              </Show>
            </p>
            <div
              class={["guild-plan__bar", { "guild-plan__bar--low": view().low }]}
              role="meter"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view().percentLeft}
              aria-label="Usage left"
            >
              <span style={{ width: `${Math.max(0, Math.min(100, view().percentLeft))}%` }} />
            </div>
            <Show when={pickerOpen()}>
              <Show when={view().pro}>
                <p class="guild-plan__today">
                  One plan per workspace. To switch, cancel in Manage plan; when it ends, choose a
                  new one here.
                </p>
              </Show>
              <GuildPlanPicker view={view()} onChoose={(plan) => void choose(plan)} />
            </Show>
            <Show when={note()}>
              <p class="guild-plan__today">{note()}</p>
            </Show>
          </section>
        );
      }}
    </Show>
  );
}
