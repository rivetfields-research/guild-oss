import { noteCronJobsStoreCommit } from "../store.js";
import { locked } from "./locked.js";
import { refreshCronScheduler } from "./scheduler-actor.js";
import type { CronServiceState } from "./state.js";
import { ensureLoaded } from "./store.js";

/** Install the lifecycle transaction's committed schedule facts before the RPC returns. */
export async function notifyAgentLifecycleChanged(
  state: CronServiceState,
  storeKeys: readonly string[],
): Promise<void> {
  for (const storeKey of storeKeys) {
    noteCronJobsStoreCommit(storeKey);
  }
  await locked(state, async () => {
    await ensureLoaded(state);
  });
  refreshCronScheduler(state);
}
