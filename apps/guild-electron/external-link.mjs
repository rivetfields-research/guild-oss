/**
 * Which links leave Guild for the person's own browser. Both workspace windows (Guild Cloud
 * and the workspace on this Mac) send link clicks here; nothing opens inside Guild.
 *
 * Only a web page qualifies (https:, or http: such as a worker's localhost preview), never
 * file:, javascript:, a custom scheme, or an address that carries a user name or password.
 */
export function externalLink(raw) {
  try {
    const url = new URL(raw);
    const web = url.protocol === "https:" || url.protocol === "http:";
    return web && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}
