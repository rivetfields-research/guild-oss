import { createHash } from "node:crypto";
import { OAUTH_PAGE_STYLES } from "../shared/oauth-page.js";

// The page carries the Guild app icon inline (img-src data:); nothing else loads.
export const OAUTH_PAGE_CSP = `default-src 'none'; style-src 'sha256-${createHash("sha256").update(OAUTH_PAGE_STYLES).digest("base64")}'; img-src data:; frame-ancestors 'none'`;
