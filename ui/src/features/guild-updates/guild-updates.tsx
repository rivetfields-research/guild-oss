import { onCleanup, Show } from "solid-js";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsValue,
} from "../../components/solid/settings-ui.tsx";
import { describeAppUpdate, isLocalPage, useAppUpdates } from "./app-updates.ts";

/**
 * Settings → Updates for Guild. In the Mac app: the app's version, a check, and the restart that
 * finishes an update. In a browser: Guild Cloud updates by itself, and a workspace on a device
 * updates with the Guild app.
 */
export function GuildUpdates(props: { workspaceVersion?: string | null }) {
  const updates = useAppUpdates();
  onCleanup(updates.stop);
  const busy = () => {
    const state = updates.view()?.state;
    return state === "checking" || state === "downloading";
  };
  return (
    <SettingsPage>
      <Show
        when={updates.bridge}
        fallback={
          <SettingsSection title="Updates">
            <SettingsRow
              title={
                isLocalPage() ? "Updates with the Guild app" : "Guild Cloud updates automatically"
              }
              description={
                isLocalPage()
                  ? "Open Guild on this device to check for a new version."
                  : "There's nothing to install. You always have the latest version."
              }
            />
          </SettingsSection>
        }
      >
        <SettingsSection title="Guild app">
          <SettingsRow
            title="Version"
            control={<SettingsValue value={updates.view()?.version ?? "…"} />}
          />
          <SettingsRow
            title="Updates"
            role="status"
            description={updates.view() ? describeAppUpdate(updates.view()!) : "…"}
            control={
              <Show
                when={updates.view()?.state === "ready"}
                fallback={
                  <Show when={updates.view() && updates.view()!.state !== "unavailable"}>
                    <button
                      class="btn btn--sm"
                      type="button"
                      disabled={busy()}
                      onClick={() => updates.bridge!.check()}
                    >
                      Check for updates
                    </button>
                  </Show>
                }
              >
                <button
                  class="btn btn--sm primary"
                  type="button"
                  onClick={() => updates.bridge!.restart()}
                >
                  Restart to update
                </button>
              </Show>
            }
          />
          <Show when={isLocalPage()}>
            <SettingsRow
              title="After you quit"
              description="The local engine keeps running so Guild opens quickly next time."
            />
          </Show>
        </SettingsSection>
      </Show>
      <Show when={props.workspaceVersion}>
        <SettingsSection title="Workspace">
          <SettingsRow
            title="Engine version"
            control={<SettingsValue value={props.workspaceVersion!} mono />}
          />
        </SettingsSection>
      </Show>
    </SettingsPage>
  );
}
