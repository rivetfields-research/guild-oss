import { GUILD_APP_ICON_DATA_URI } from "./guild-app-icon.js";
import { escapeHtml } from "./html-escape.js";

// Callback transports admit exactly these bytes through their stylesheet CSP hash.
export const OAUTH_PAGE_STYLES = `
    :root {
      color-scheme: light;
      --text: #1d2321;
      --text-dim: #66706b;
      --page-bg: #f6f5f1;
      --surface: #ffffff;
      --line: #e6e4dd;
      --detail-bg: #f3f2ee;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-synthesis: none;
      -webkit-font-smoothing: antialiased;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 48px 16px;
      background: var(--page-bg);
      color: var(--text);
      text-align: center;
    }
    main {
      width: min(100%, 400px);
      padding: 44px 36px 36px;
      border: 1px solid var(--line);
      border-radius: 20px;
      background: var(--surface);
      box-shadow: 0 1px 2px rgb(29 35 33 / 0.04), 0 16px 40px rgb(29 35 33 / 0.06);
      overflow-wrap: anywhere;
    }
    .icon {
      display: block;
      width: 60px;
      height: 60px;
      margin: 0 auto 28px;
      border-radius: 14px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 23px;
      line-height: 1.25;
      font-weight: 650;
      letter-spacing: -0.015em;
      text-wrap: balance;
    }
    p {
      margin: 0;
      color: var(--text-dim);
      font-size: 15px;
      line-height: 1.55;
    }
    .details {
      margin-top: 24px;
      padding: 14px 16px;
      border-radius: 12px;
      background: var(--detail-bg);
      color: var(--text-dim);
      font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      text-align: left;
      white-space: pre-wrap;
    }
    @media (max-width: 480px) {
      main { padding: 36px 22px 28px; border-radius: 16px; }
      h1 { font-size: 21px; }
    }
`;

export function renderOAuthPage(options: {
  title: string;
  heading: string;
  message: string;
  details?: string;
}): string {
  const title = escapeHtml(options.title);
  const heading = escapeHtml(options.heading);
  const message = escapeHtml(options.message);
  const details = options.details ? escapeHtml(options.details) : undefined;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light" />
  <title>${title}</title>
  <style>${OAUTH_PAGE_STYLES}</style>
</head>
<body>
  <main>
    <img class="icon" src="${GUILD_APP_ICON_DATA_URI}" alt="Guild" width="60" height="60" />
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}

/** Renders the local OAuth callback success page after provider authentication completes. */
export function oauthSuccessHtml(message: string): string {
  return renderOAuthPage({
    title: "Signed in to Guild",
    heading: "You're signed in",
    message,
  });
}

/** Renders the local OAuth callback error page without exposing raw credential material. */
export function oauthErrorHtml(message: string, details?: string): string {
  return renderOAuthPage({
    title: "Sign-in didn't finish",
    heading: "Sign-in didn't finish",
    message,
    details,
  });
}
