import type { CronService } from "../cron/service.js";
import type { GatewayCronServiceContract } from "./server-cron-contract.js";

/**
 * Serve a bare scheduler as the Gateway's cron. The Gateway adds the worker
 * source check from its command and stream watchers (server-cron.ts); a bare
 * scheduler has neither, so its workers' sources are always idle.
 */
export function asGatewayCron(cron: CronService): GatewayCronServiceContract {
  return Object.assign(cron, { assertAgentSourcesIdle: async () => {} });
}
