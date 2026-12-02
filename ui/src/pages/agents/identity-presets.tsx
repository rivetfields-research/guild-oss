import { render } from "lit";
import { For } from "solid-js";
import { renderAgentAvatarFace } from "../../components/agent-avatar-face.ts";
import { t } from "../../lib/reactive/i18n.ts";
import { LitContent } from "../../lit/solid-bridge.ts";

export const workerIdentityNames = ["Sage", "Scout", "Nova", "Atlas", "Lumi", "River"] as const;

/** Reuse the existing face artwork and normal avatar upload/save contract. */
export function workerIdentityAvatar(name: string): File {
  const container = document.createElement("div");
  render(renderAgentAvatarFace(name.toLowerCase()), container);
  const svg = container.querySelector("svg");
  if (!svg) {
    throw new Error("Worker avatar could not be rendered");
  }
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", "96");
  svg.setAttribute("height", "96");
  return new File([svg.outerHTML], `${name.toLowerCase()}.svg`, { type: "image/svg+xml" });
}

export function WorkerIdentityPresets(props: {
  disabled: boolean;
  onSelect: (name: string, avatar: File) => void;
}) {
  return (
    <fieldset class="worker-identity-presets" disabled={props.disabled}>
      <legend>{t("agents.identity.pickCharacter")}</legend>
      <div class="worker-identity-presets__grid">
        <For each={workerIdentityNames}>
          {(name) => (
            <button
              type="button"
              class="worker-identity-presets__option"
              aria-label={t("agents.identity.useCharacter", { name: name })}
              onClick={() => {
                if (!props.disabled) {
                  props.onSelect(name, workerIdentityAvatar(name));
                }
              }}
            >
              <span class="worker-identity-presets__face" aria-hidden="true">
                <LitContent render={() => renderAgentAvatarFace(name.toLowerCase())} />
              </span>
              <span>{name}</span>
            </button>
          )}
        </For>
      </div>
      <p class="settings-row__desc">{t("agents.identity.characterHint")}</p>
    </fieldset>
  );
}
