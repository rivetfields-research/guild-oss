/**
 * Google (Gmail, Calendar, Drive) in Accounts and Models.
 *
 * Guild's Google tools run gog (gogcli, https://gogcli.sh). gog needs an OAuth client the
 * person makes in their own Google Cloud project ("Desktop app"), then a browser sign-in. Its
 * refresh token stays in the macOS Keychain, on this Mac. This module holds everything that
 * can be checked without Electron: where gog is, the commands Guild runs, reading their
 * output, checking the downloaded client file, and the guide's fixed links.
 *
 * gog always runs from an argument array (execFile/spawn, never a shell). The client secret
 * and tokens are never logged, shown or kept: the client file goes to gog on stdin, and gog's
 * errors are cut down to one line with anything secret-shaped removed.
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";

export const INSTALL_COMMAND = "brew install gogcli";

/** What Guild asks Google for: the services the gog skill uses. */
export const GOOGLE_SERVICES = ["gmail", "calendar", "drive", "contacts", "docs", "sheets"];

/** The Google APIs behind those services, for the console's "enable APIs" page. */
export const GOOGLE_APIS = [
  "gmail.googleapis.com",
  "calendar-json.googleapis.com",
  "drive.googleapis.com",
  "people.googleapis.com",
  "docs.googleapis.com",
  "sheets.googleapis.com",
];

/** Largest client file Guild reads. A real one is well under 1 KB. */
export const CLIENT_FILE_MAX_BYTES = 64 * 1024;

/** The guide. Each step's link is fixed here; the window only names the step. */
export const GOOGLE_STEPS = [
  {
    id: "project",
    title: "Create a Google Cloud project",
    text: "Any name works, for example “Guild”. It’s free.",
    link: "Open Google Cloud",
    url: "https://console.cloud.google.com/projectcreate",
  },
  {
    id: "apis",
    title: "Turn on Gmail, Calendar and Drive",
    text: "Pick your new project and click Enable. Contacts, Docs and Sheets are included.",
    link: "Enable the APIs",
    url: "https://console.cloud.google.com/flows/enableapi?apiid=" + GOOGLE_APIS.join(","),
  },
  {
    id: "consent",
    title: "Set up the sign-in screen",
    text: "Click Get started, choose External, and fill in the app name and your email.",
    link: "Open the sign-in screen settings",
    url: "https://console.cloud.google.com/auth/branding",
  },
  {
    id: "audience",
    title: "Publish the app for your own use",
    text:
      "Click Publish app so your sign-in doesn’t expire every 7 days. Google will later warn that it hasn’t verified the app; that’s expected, because the app is your own project. Only if Google won’t let you publish, add your Gmail address under Test users instead.",
    link: "Open Audience",
    url: "https://console.cloud.google.com/auth/audience",
  },
  {
    id: "client",
    title: "Create a Desktop app client",
    text: "Choose Desktop app as the type, click Create, then Download JSON.",
    link: "Create the client",
    url: "https://console.cloud.google.com/auth/clients/create",
  },
];

/** The URL behind a guide step's action (`google-open-<id>`), or undefined. */
export function stepURL(action) {
  const id = typeof action === "string" && action.startsWith("google-open-") ? action.slice(12) : "";
  return GOOGLE_STEPS.find((step) => step.id === id)?.url;
}

/** Where Homebrew puts `gog` on Apple silicon and Intel Macs. */
export const GOG_CANDIDATES = ["/opt/homebrew/bin/gog", "/usr/local/bin/gog"];

const runnable = (file) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The `gog` command on this Mac, or undefined when it is not installed. */
export function findGog(isRunnable = runnable) {
  return GOG_CANDIDATES.find((file) => isRunnable(file));
}

/** gog's environment: the person's home (for the Keychain and gog's config) and a short PATH. */
export function gogEnv(gog, base = process.env) {
  const env = {
    HOME: base.HOME,
    USER: base.USER,
    LOGNAME: base.LOGNAME,
    LANG: base.LANG ?? "en_US.UTF-8",
    TMPDIR: base.TMPDIR,
    NO_COLOR: "1",
    // `open` (in /usr/bin) is how gog opens the browser.
    PATH: [path.dirname(gog), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

const emailAddress = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/u;

/** A typed email, trimmed and checked, or undefined. */
export function checkEmail(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length <= 320 && emailAddress.test(value) ? value : undefined;
}

/** gog's argument arrays. Nothing here is ever joined into a shell line. */
export const gogCommands = {
  accounts: () => ["auth", "list", "--json", "--no-input"],
  clients: () => ["auth", "credentials", "list", "--json", "--no-input"],
  /** The client file arrives on stdin ("-"), exactly as Guild checked it. */
  saveClient: () => ["auth", "credentials", "set", "-", "--no-input"],
  signIn(raw) {
    const email = checkEmail(raw);
    if (!email) throw new Error("Not an email address");
    return ["auth", "add", email, "--services", GOOGLE_SERVICES.join(","), "--timeout", "5m"];
  },
};

function parseJSON(text) {
  try {
    return JSON.parse(String(text ?? ""));
  } catch {
    return undefined;
  }
}

/** Signed-in Google accounts from `gog auth list --json`, as email addresses. */
export function parseGogAccounts(text) {
  const data = parseJSON(text);
  if (!Array.isArray(data?.accounts)) throw new Error("gog accounts could not be read");
  return data.accounts
    .map((account) => account?.email)
    .filter((email) => typeof email === "string" && emailAddress.test(email));
}

/** Whether gog has an OAuth client saved, from `gog auth credentials list --json`. */
export function parseGogClients(text) {
  const data = parseJSON(text);
  if (!Array.isArray(data?.clients)) throw new Error("gog clients could not be read");
  return data.clients.some((client) => typeof client?.client === "string");
}

/**
 * Checks a downloaded file is a Desktop app OAuth client. Gives back the text to hand to gog,
 * or an error to show. The secret is never part of what comes back to show.
 */
export function checkClientFile(text) {
  if (typeof text !== "string" || !text.trim()) return { error: "That file is empty." };
  if (Buffer.byteLength(text) > CLIENT_FILE_MAX_BYTES) {
    return { error: "That file is too large to be a Google OAuth client." };
  }
  const data = parseJSON(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { error: "That isn’t a JSON file from Google Cloud." };
  }
  if (data.web && !data.installed) {
    return { error: "That client is a Web application. Create one of type Desktop app." };
  }
  const client = data.installed;
  if (
    !client ||
    typeof client.client_id !== "string" ||
    !/^[A-Za-z0-9._-]{1,200}\.apps\.googleusercontent\.com$/u.test(client.client_id)
  ) {
    return { error: "That isn’t a Desktop app OAuth client. Download the JSON from the client you created." };
  }
  if (typeof client.client_secret !== "string" || !client.client_secret) {
    return { error: "That client file has no secret. Download it again from Google Cloud." };
  }
  return { text };
}

/** How far `gog auth add` has got, from what it printed so far. */
export function signInStage(output) {
  const text = String(output ?? "");
  if (/^email\t/mu.test(text)) return "done";
  if (/Authorization received/iu.test(text)) return "finishing";
  if (/Opening browser|visit this URL/iu.test(text)) return "browser";
  return "starting";
}

/** The Google sign-in page gog printed, for "Open it again". Only accounts.google.com. */
export function signInURL(output) {
  for (const match of String(output ?? "").matchAll(/https:\/\/[^\s"'<>]+/gu)) {
    try {
      const url = new URL(match[0]);
      if (url.hostname === "accounts.google.com" && !url.username && !url.password) return url.href;
    } catch {
      // Not an address.
    }
  }
  return undefined;
}

/** Removes anything secret-shaped from gog output before Guild shows a line of it. */
export function redact(text) {
  return String(text ?? "")
    .replace(/GOCSPX-[A-Za-z0-9_-]+/gu, "[secret]")
    .replace(/ya29\.[A-Za-z0-9._-]+/gu, "[token]")
    .replace(/1\/\/[A-Za-z0-9._-]+/gu, "[token]")
    .replace(/((?:client_secret|refresh_token|access_token|code)["']?\s*[:=]\s*["']?)[^\s"'&,}]+/giu, "$1[hidden]")
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/gu, "$1");
}

/** A short, plain message for a gog failure. */
export function gogError(output, { kind = "sign-in" } = {}) {
  const text = String(output ?? "");
  if (/access_denied/iu.test(text)) {
    return "Google didn’t allow access. Check the app is published (or you’re a test user), then try again.";
  }
  if (/authorized as .+, expected/iu.test(text)) {
    return "You approved a different Google account than the one you typed. Try again with the same account.";
  }
  if (/deadline exceeded|timed? ?out|timeout/iu.test(text)) {
    return "The sign-in timed out. Try again and approve it in your browser.";
  }
  if (/keychain/iu.test(text)) {
    return "macOS Keychain didn’t let gog save your sign-in. Allow it when macOS asks, then try again.";
  }
  if (/credentials|client/iu.test(text) && /missing|not found|no oauth|no such file/iu.test(text)) {
    return "gog has no OAuth client yet. Choose the downloaded file first.";
  }
  const line = redact(text)
    .split("\n")
    .map((value) => value.trim())
    .filter((value) => value && !value.startsWith("Google sign-in requires"))
    .at(-1);
  const prefix = kind === "client" ? "gog couldn’t save the client" : "Sign-in didn’t finish";
  return line ? `${prefix}: ${line.slice(0, 200)}` : `${prefix}. Try again.`;
}

/** Runs one short gog command. Resolves `{ code, stdout, stderr }`; never throws for exit codes. */
export function runGog(gog, args, { input, timeoutMs = 30_000, run = execFile } = {}) {
  return new Promise((resolve) => {
    const child = run(
      gog,
      args,
      { env: gogEnv(gog), timeout: timeoutMs, maxBuffer: 1024 * 1024, shell: false, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
    child?.stdin?.on?.("error", () => {});
    if (input !== undefined) child?.stdin?.end(input);
    else child?.stdin?.end();
  });
}

/**
 * Runs `gog auth add`, which opens the browser itself and waits for the approval. `onOutput`
 * gets everything printed so far (for signInStage/signInURL). Resolves `{ code, output }`.
 */
export function startGogSignIn(gog, email, { signal, onOutput, timeoutMs = 6 * 60_000, start = spawn } = {}) {
  const args = gogCommands.signIn(email);
  return new Promise((resolve, reject) => {
    const child = start(gog, args, { env: gogEnv(gog), stdio: ["ignore", "pipe", "pipe"], shell: false });
    let output = "";
    const stop = () => {
      try {
        child.kill("SIGTERM");
      } catch {}
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    const take = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-64 * 1024);
      onOutput?.(output);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve({ code, output, cancelled: Boolean(signal?.aborted) });
    });
  });
}

/** The view for the Google section of Accounts and Models. Never carries a URL or a secret. */
export function googleView(state = {}) {
  return {
    installed: state.installed,
    installCommand: INSTALL_COMMAND,
    accounts: state.accounts ?? [],
    clientReady: Boolean(state.clientReady),
    checking: Boolean(state.checking),
    working: state.working,
    reopen: Boolean(state.url),
    notice: state.notice,
    error: state.error,
    steps: GOOGLE_STEPS.map(({ id, title, text, link }) => ({ id, title, text, link })),
  };
}
