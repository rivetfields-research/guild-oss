import { resolveThemeBranding } from "../../packages/gateway-protocol/src/theme.js";

/**
 * The product name in text a customer reads: chat replies, error messages and
 * status notices. It is the same default the Control UI shows
 * (`resolveThemeBranding`), so the two never disagree. Technical names stay as
 * they are: the `openclaw` CLI, config keys, env vars, log lines and docs.
 */
export const PRODUCT_NAME = resolveThemeBranding(undefined).brandName;
