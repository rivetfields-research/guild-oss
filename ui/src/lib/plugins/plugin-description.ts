import { PRODUCT_NAME } from "../../../../src/shared/product-name.js";

const LEADING_ENGINE_NAME = /^\s*OpenClaw\s+(?=\S)/u;
const ENGINE_NAME = /\bOpenClaw\b/gu;

/**
 * Plugin text written for the engine's own builds ("OpenClaw Brave Search provider plugin",
 * "Manage OpenClaw's dedicated browser") in this product's words. A leading engine name is
 * dropped, since the plugin list already sits inside the product; any other mention becomes the
 * product name. Builds that keep the engine's name show the text unchanged.
 */
export function presentPluginText(
  text: string | undefined,
  productName: string = PRODUCT_NAME,
): string | undefined {
  if (!text || productName === "OpenClaw" || !text.includes("OpenClaw")) {
    return text;
  }
  const stripped = text.replace(LEADING_ENGINE_NAME, "");
  const leading =
    stripped === text ? text : stripped.charAt(0).toLocaleUpperCase() + stripped.slice(1);
  return leading.replace(ENGINE_NAME, productName);
}
