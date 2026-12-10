import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveExpiresAtMsFromDurationSeconds } from "openclaw/plugin-sdk/number-runtime";
import type {
  ProviderAuthContext,
  ProviderAuthMethod,
  ProviderAuthResult,
} from "openclaw/plugin-sdk/plugin-entry";
import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { createPluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-store-runtime";
import {
  buildOauthProviderAuthResult,
  generatePkceVerifierChallenge,
  ProviderAuthFailure,
  type OAuthCredential,
} from "openclaw/plugin-sdk/provider-auth";
import {
  startProviderOAuthLoopbackCallbackServer,
  waitForOAuthRedirect,
} from "openclaw/plugin-sdk/provider-auth-runtime";
import { readProviderJsonObjectResponse } from "openclaw/plugin-sdk/provider-http";
import {
  createOAuthRefreshError,
  createOAuthRefreshResponseError,
  generateOAuthState,
  parseOAuthAuthorizationInput,
  readOAuthRefreshErrorReason,
  withOAuthLoginAbort,
} from "openclaw/plugin-sdk/provider-oauth-runtime";
import { createSubsystemLogger } from "openclaw/plugin-sdk/runtime-env";
import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import { readNonBlankString } from "openclaw/plugin-sdk/string-coerce-runtime";
import { waitForGooglePlanChatPaste } from "./plan-chat-paste.js";
import { relayGooglePlanCode } from "./plan-node-relay.js";

// The Google `Desktop app` client comes from the build, never from source: Guild's build writes
// google-plan-client.json beside the bundled engine (build-engine.mjs). The env vars below
// override it. An installed app's secret cannot stay secret (RFC 8252 section 8.5) and Google
// treats it as non-confidential; loopback redirects, PKCE and DPoP protect the grant.
export const GOOGLE_PLAN_CLIENT_ID_ENV = "GUILD_GOOGLE_PLAN_CLIENT_ID";
export const GOOGLE_PLAN_CLIENT_SECRET_ENV = "GUILD_GOOGLE_PLAN_CLIENT_SECRET";
export const GOOGLE_PLAN_CLIENT_FILE_ENV = "GUILD_GOOGLE_PLAN_CLIENT_FILE";
const GOOGLE_PLAN_CLIENT_FILE = "google-plan-client.json";
const NOT_CONFIGURED_MESSAGE =
  "Google sign-in isn't set up in this build of Guild. Use a Gemini API key instead.";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PLAN_SCOPE = "https://www.googleapis.com/auth/generative-language.peruserquota";
const LOOPBACK_PORT = 8787;
// Google: close the loopback listener after 10 minutes, which leaves time for a plan upgrade.
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 30_000;
const TOKEN_MAX_BYTES = 256 * 1024;

const GOOGLE_PLAN_DEFAULT_MODEL = "google/gemini-4-hydrogen";
const SIGN_IN_NOTE = [
  'Sign in with the Google account that has your Google AI subscription, and keep "Use your Google Account to access generative AI capabilities" checked.',
  "Google decides which plans can use this sign-in. Today it allows Google AI Ultra, and it may add other plans.",
].join("\n");
// Google shows this page, and never redirects, for an account the plan sign-in does not serve.
const ACCESS_BLOCKED_NOTE =
  "Google showed \"Access blocked\": Google didn't allow this account's plan to sign in this way. Close that page and use a Gemini API key instead.";
const TIMED_OUT_NOTE =
  "Sign-in timed out. If Google showed an \"Access blocked\" page, Google didn't allow this account's plan to sign in this way: use a Gemini API key instead.";
const PASTE_PROMPT =
  "Approve sign-in in your browser. If the browser then shows a page that can't load, paste that page's address here";
const UNPAID_SERVICES_NOTE =
  "Requests run under the Gemini API Unpaid Services Terms (https://aistudio.google.com/docs/terms#unpaid-services): Google may use prompts and responses to improve its products. For Paid Services data terms, use a Gemini API key.";

type DpopJwk = NonNullable<OAuthCredential["dpop"]>["jwk"];
type GooglePlanClient = { clientId: string; clientSecret?: string };

/**
 * The build's client file: GUILD_GOOGLE_PLAN_CLIENT_FILE, else google-plan-client.json in the
 * bundled engine's folder (the entry runs from <engine>/app/node_modules/openclaw/openclaw.mjs).
 * Accepts Google's downloaded client JSON ({ installed: { client_id, client_secret } }) or the
 * flat { client_id, client_secret } the build writes.
 */
export function readGooglePlanClientFile(
  env: NodeJS.ProcessEnv = process.env,
  entry: string | undefined = process.argv[1],
): GooglePlanClient | undefined {
  const file =
    env[GOOGLE_PLAN_CLIENT_FILE_ENV]?.trim() ||
    (entry ? path.join(path.dirname(entry), "..", "..", "..", GOOGLE_PLAN_CLIENT_FILE) : "");
  if (!file) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  const record = (raw as { installed?: unknown })?.installed ?? raw;
  const clientId = readNonBlankString((record as { client_id?: unknown })?.client_id);
  if (!clientId) {
    return undefined;
  }
  const clientSecret = readNonBlankString((record as { client_secret?: unknown })?.client_secret);
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

/** The OAuth client for a new sign-in: the env override when set, else the build's file. */
export function resolveGooglePlanClient(
  env: NodeJS.ProcessEnv = process.env,
  entry: string | undefined = process.argv[1],
): GooglePlanClient | undefined {
  const clientId = env[GOOGLE_PLAN_CLIENT_ID_ENV]?.trim();
  if (clientId) {
    const clientSecret = env[GOOGLE_PLAN_CLIENT_SECRET_ENV]?.trim();
    return { clientId, ...(clientSecret ? { clientSecret } : {}) };
  }
  return readGooglePlanClientFile(env, entry);
}

/**
 * The client that issued a saved sign-in. Google ties a refresh token to its client, so a
 * refresh must use that client; a sign-in saved without a client ID uses the current one.
 */
function resolveGooglePlanRefreshClient(
  credential: OAuthCredential,
  env: NodeJS.ProcessEnv = process.env,
): GooglePlanClient | undefined {
  const current = resolveGooglePlanClient(env);
  const issuer = credential.clientId?.trim();
  if (!issuer) {
    return current;
  }
  return current?.clientId === issuer ? current : undefined;
}

function clientForm(client: GooglePlanClient) {
  return {
    client_id: client.clientId,
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
  };
}
type TokenGrant = { form: Record<string, string>; key: KeyObject; nonce?: string };

// RFC 9449 proof for Google's token endpoint: ES256 as raw R||S, and only kty/crv/x/y in the header.
function dpopProof(key: KeyObject, jti: string, nonce: string | undefined, skewMs: number) {
  const { kty, crv, x, y } = createPublicKey(key).export({ format: "jwk" });
  const input = [
    { typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } },
    {
      jti,
      htm: "POST",
      htu: TOKEN_URL,
      iat: Math.floor((Date.now() + skewMs) / 1000),
      ...(nonce ? { nonce } : {}),
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
}

async function postToken(
  { form, key }: TokenGrant,
  nonce: string | undefined,
  skewMs: number,
  signal?: AbortSignal,
) {
  const refreshing = form.grant_type === "refresh_token";
  // Exchange: jti is the code's hash and no nonce. Refresh: a fresh jti and Google's nonce.
  const jti = refreshing
    ? randomBytes(24).toString("base64url")
    : createHash("sha256")
        .update(form.code ?? "")
        .digest("base64url");
  let dispatched = false;
  const { response, release } = await fetchWithSsrFGuard({
    url: TOKEN_URL,
    beforeRequest: () => {
      dispatched = true;
    },
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        DPoP: dpopProof(key, jti, refreshing ? nonce : undefined, skewMs),
      },
      body: new URLSearchParams(form),
    },
    signal,
    timeoutMs: TOKEN_TIMEOUT_MS,
    requireHttps: true,
    auditContext: "google-plan-oauth-token",
  }).catch((cause: unknown) => {
    if (!refreshing) {
      throw new ProviderAuthFailure("network", { cause });
    }
    // Google documents refresh grants as reusable, so a lost request never ends the sign-in.
    throw createOAuthRefreshError(
      "Google token refresh transport failed",
      dispatched
        ? {
            version: 1,
            phase: "token-response",
            outcome: "unchanged",
            recovery: { kind: "later", evidence: "documented-reusable-grant" },
          }
        : {
            version: 1,
            phase: "before-dispatch",
            outcome: "not-attempted",
            recovery: { kind: "later", evidence: "dispatch-not-started" },
          },
      { cause },
    );
  });
  try {
    const payload = await readProviderJsonObjectResponse(response, "Google token", {
      maxBytes: TOKEN_MAX_BYTES,
    }).catch(() => undefined);
    return { response, payload };
  } finally {
    await release();
  }
}

/**
 * One token request. A refresh retries at most once: with Google's new `DPoP-Nonce`
 * (`use_dpop_nonce`, expected on the first refresh) or with its clock (`invalid_dpop_proof`).
 * The authorization code is single-use and never retried.
 */
async function requestToken(grant: TokenGrant, signal?: AbortSignal) {
  const refreshing = grant.form.grant_type === "refresh_token";
  let nonce = grant.nonce;
  let { response, payload } = await postToken(grant, nonce, 0, signal);
  if (refreshing && response.status === 400) {
    const retryNonce = response.headers.get("dpop-nonce") ?? undefined;
    const serverTime = Date.parse(response.headers.get("date") ?? "");
    if (payload?.error === "use_dpop_nonce" && retryNonce) {
      nonce = retryNonce;
      ({ response, payload } = await postToken(grant, nonce, 0, signal));
    } else if (payload?.error === "invalid_dpop_proof" && Number.isFinite(serverTime)) {
      ({ response, payload } = await postToken(grant, nonce, serverTime - Date.now(), signal));
    }
  }
  if (refreshing && (!response.ok || !payload || readOAuthRefreshErrorReason(payload))) {
    throw createOAuthRefreshResponseError(
      "Google token refresh",
      response.status,
      payload,
      "documented-reusable-grant",
    );
  }
  if (!response.ok || !payload) {
    const error = readNonBlankString(payload?.error);
    throw new ProviderAuthFailure(
      response.status >= 500 || response.status === 429 ? "provider_unavailable" : "grant_rejected",
      { providerDetail: `Google rejected this sign-in (${error ?? `HTTP ${response.status}`}).` },
    );
  }
  const access = readNonBlankString(payload.access_token);
  const expires = resolveExpiresAtMsFromDurationSeconds(payload.expires_in, { nowMs: Date.now() });
  if (!access || expires === undefined) {
    const message = "Google token response had no usable access_token or expires_in.";
    throw refreshing
      ? createOAuthRefreshError(message, {
          version: 1,
          phase: "after-token-response",
          outcome: "unknown",
          status: response.status,
        })
      : new ProviderAuthFailure("provider_unavailable", { providerDetail: message });
  }
  return {
    access,
    expires,
    refresh: readNonBlankString(payload.refresh_token),
    refreshExpiresAt: resolveExpiresAtMsFromDurationSeconds(payload.refresh_token_expires_in, {
      nowMs: Date.now(),
    }),
    scope: readNonBlankString(payload.scope),
    idToken: readNonBlankString(payload.id_token),
    nonce: response.headers.get("dpop-nonce") ?? nonce,
  };
}

function hasPlanScope(scope: string | undefined) {
  return scope?.split(/\s+/).includes(PLAN_SCOPE) ?? false;
}

// The ID token comes straight from Google's token endpoint over TLS, so its claims are
// checked (issuer, audience, expiry, nonce) without a signature check (OIDC Core 3.1.3.7).
function readIdentity(idToken: string | undefined, nonce: string, clientId: string) {
  let claims: Record<string, unknown> = {};
  try {
    claims = JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    // Rejected below.
  }
  const sub = readNonBlankString(claims.sub);
  if (
    !sub ||
    !["https://accounts.google.com", "accounts.google.com"].includes(String(claims.iss)) ||
    claims.aud !== clientId ||
    claims.nonce !== nonce ||
    typeof claims.exp !== "number" ||
    claims.exp * 1000 < Date.now() - 60_000
  ) {
    throw new ProviderAuthFailure("grant_rejected", {
      providerDetail: "Google returned an ID token that does not match this sign-in.",
    });
  }
  return { sub, email: readNonBlankString(claims.email) };
}

function connectedMessage(email: string | undefined) {
  return email ? `Google AI subscription connected (${email})` : "Google AI subscription connected";
}

async function exchangeCode(
  ctx: ProviderAuthContext,
  attempt: {
    code: string;
    verifier: string;
    redirectUri: string;
    nonce: string;
    client: GooglePlanClient;
  },
): Promise<ProviderAuthResult> {
  // A fresh device key per sign-in: Google binds the refresh token to it.
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const token = await requestToken(
    {
      form: {
        grant_type: "authorization_code",
        code: attempt.code,
        code_verifier: attempt.verifier,
        redirect_uri: attempt.redirectUri,
        ...clientForm(attempt.client),
      },
      key: privateKey,
    },
    ctx.signal,
  );
  if (!hasPlanScope(token.scope) || !token.refresh) {
    // Google remembers a partial grant and can skip its consent screen next time, so the
    // next sign-in asks for consent again (Google: omit prompt unless the grant came back short).
    await withReconsentStore(ctx, "save", (store) => store.register(RECONSENT_KEY, {}));
    throw hasPlanScope(token.scope)
      ? new ProviderAuthFailure("grant_rejected", {
          providerDetail: "Google returned no refresh token for this sign-in.",
        })
      : new ProviderAuthFailure("scope_missing", {
          providerDetail:
            'Google sign-in finished without the Gemini permission. When you sign in again, keep "Use your Google Account to access generative AI capabilities" checked.',
        });
  }
  const { sub, email } = readIdentity(token.idToken, attempt.nonce, attempt.client.clientId);
  await withReconsentStore(ctx, "clear", (store) => store.delete(RECONSENT_KEY));
  // Signing in again keeps the account's existing profile (multi-account by Google `sub`).
  const existing = ctx.existingProfiles?.find(
    ({ credential }) =>
      credential.type === "oauth" &&
      credential.provider === "google" &&
      (credential.accountId
        ? credential.accountId === sub
        : email !== undefined && credential.email === email),
  );
  // Sign-in and refresh use separate server nonces, so the exchange nonce is not kept.
  // SAFETY: Node exports a P-256 private key as an EC JWK with x, y and d.
  const dpop = { jwk: privateKey.export({ format: "jwk" }) as DpopJwk };
  return buildOauthProviderAuthResult({
    providerId: "google",
    defaultModel: GOOGLE_PLAN_DEFAULT_MODEL,
    access: token.access,
    refresh: token.refresh,
    expires: token.expires,
    email,
    profileName: existing ? existing.profileId.slice("google:".length) : sub,
    credentialExtra: {
      accountId: sub,
      // Refresh must use the client that issued this grant.
      clientId: attempt.client.clientId,
      subscriptionType: "google-ai",
      dpop,
      ...(token.refreshExpiresAt ? { refreshExpiresAt: token.refreshExpiresAt } : {}),
    },
    notes: [
      `${connectedMessage(email)}.`,
      "Your Google AI subscription has one monthly allowance shared across its models. When it runs out, wait for it to refresh or use a Gemini API key.",
      UNPAID_SERVICES_NOTE,
    ],
  });
}

// One machine-local fact: the last sign-in came back short, so the next one asks for consent.
// No account hint: an install can hold several Google accounts.
const RECONSENT_KEY = "next-sign-in";
const reconsentLog = createSubsystemLogger("google/plan-sign-in");
// Best effort: sign-in never fails on this flag; without it the next sign-in skips forced consent.
async function withReconsentStore<T>(
  ctx: Pick<ProviderAuthContext, "env">,
  action: string,
  use: (store: PluginStateKeyedStore<Record<string, never>>) => Promise<T>,
): Promise<T | undefined> {
  try {
    return await use(
      createPluginStateKeyedStore<Record<string, never>>("google", {
        namespace: "plan-reconsent",
        maxEntries: 1,
        env: ctx.env,
      }),
    );
  } catch (error) {
    reconsentLog.warn(
      `Could not ${action} the Google plan re-consent flag: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function buildAuthorizeUrl(params: {
  clientId: string;
  challenge: string;
  state: string;
  nonce: string;
  redirectUri: string;
  reconsent: boolean;
}) {
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: `openid email profile ${PLAN_SCOPE}`,
    code_challenge: params.challenge,
    code_challenge_method: "S256",
    state: params.state,
    nonce: params.nonce,
    ...(params.reconsent ? { prompt: "consent" } : {}),
  })}`;
}

function isLoopbackRedirect(redirectUrl: string) {
  const url = URL.parse(redirectUrl);
  return url?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

async function startLoopback(port: number, state: string, ctx: ProviderAuthContext) {
  return await startProviderOAuthLoopbackCallbackServer({
    redirectUrl: `http://127.0.0.1:${port}/oauth2callback`,
    expectedState: state,
    timeoutMs: SIGN_IN_TIMEOUT_MS,
    signal: ctx.signal,
  });
}

async function signIn(ctx: ProviderAuthContext): Promise<ProviderAuthResult> {
  // Read at sign-in time so an env override takes effect without a restart of this code.
  const client = resolveGooglePlanClient(ctx.env ?? process.env);
  if (!client) {
    throw new Error(NOT_CONFIGURED_MESSAGE);
  }
  const { verifier, challenge } = generatePkceVerifierChallenge();
  const state = generateOAuthState();
  const nonce = generateOAuthState();
  const reconsent =
    (await withReconsentStore(ctx, "read", (store) => store.lookup(RECONSENT_KEY))) !== undefined;
  const authorizeUrl = (redirectUri: string) =>
    buildAuthorizeUrl({
      clientId: client.clientId,
      challenge,
      state,
      nonce,
      redirectUri,
      reconsent,
    });
  const chatLogin =
    ctx.isRemote && ctx.oauth.authorize !== undefined && ctx.prompter.openUrl === undefined;

  // Control UI on a loopback address: Google returns to the Gateway's own callback. Google
  // accepts only loopback redirects for this client, so other origins decline before core
  // registers the attempt, and sign-in continues with the local listener below.
  if (ctx.oauth.authorize && !chatLogin) {
    const declined = new Error("Gateway callback is not a loopback address");
    let redirectUri = "";
    try {
      const callback = await ctx.oauth.authorize({
        state,
        timeoutMs: SIGN_IN_TIMEOUT_MS,
        buildAuthorizationUrl: (redirectUrl) => {
          if (!isLoopbackRedirect(redirectUrl)) {
            throw declined;
          }
          redirectUri = redirectUrl;
          return authorizeUrl(redirectUrl);
        },
      });
      return await exchangeCode(ctx, {
        code: callback.code,
        verifier,
        redirectUri,
        nonce,
        client,
      });
    } catch (error) {
      if (error !== declined) {
        throw error;
      }
    }
  }

  // Google needs a loopback redirect. Locally a busy 8787 falls back to a free port; a remote
  // host keeps 8787 so the SSH hint stays stable. The paste step covers a port that stays busy.
  let server: Awaited<ReturnType<typeof startLoopback>> | undefined;
  try {
    server = await startLoopback(LOOPBACK_PORT, state, ctx);
  } catch {
    ctx.signal?.throwIfAborted();
    server = ctx.isRemote ? undefined : await startLoopback(0, state, ctx).catch(() => undefined);
  }
  const redirectUri = server?.redirectUrl ?? `http://127.0.0.1:${LOOPBACK_PORT}/oauth2callback`;
  const port = new URL(redirectUri).port;
  await ctx.prompter.note(
    chatLogin
      ? [
          'Keep "Use your Google Account to access generative AI capabilities" checked. After you allow access, the browser shows a page that can\'t load. That is expected.',
          "Send that page's full address (it starts with http://127.0.0.1:8787) here.",
        ].join("\n")
      : SIGN_IN_NOTE,
    GOOGLE_PLAN_METHOD_LABEL,
  );
  // A terminal on another host: the browser's computer can forward the callback instead.
  const pastePrompt =
    ctx.isRemote && !ctx.prompter.openUrl
      ? `${PASTE_PROMPT}\nOr, before you approve, run ssh -L ${port}:127.0.0.1:${port} <this host> on the browser's computer.`
      : PASTE_PROMPT;
  let progress = ctx.prompter.progress("Starting Google sign-in…");
  const pasteAbort = new AbortController();
  const url = authorizeUrl(redirectUri);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, pasteAbort.signal]) : pasteAbort.signal;
  const chatPaste = chatLogin
    ? waitForGooglePlanChatPaste({
        state,
        signInUrl: url,
        allowMainSessionWrite: ctx.config.session?.groupScope !== "main",
        signal,
        timeoutMs: SIGN_IN_TIMEOUT_MS,
      })
    : undefined;
  // Attach immediately: opening the browser can fail before the race starts.
  void chatPaste?.catch(() => {});
  const handlers = ctx.oauth.createVpsAwareHandlers({
    isRemote: ctx.isRemote,
    prompter: ctx.prompter,
    runtime: ctx.runtime,
    spin: progress,
    openUrl: ctx.openUrl,
    localBrowserMessage: "Complete sign-in in your browser…",
    manualPromptSignal: signal,
  });
  try {
    const relay =
      ctx.isRemote && ctx.nodes
        ? relayGooglePlanCode({
            nodes: ctx.nodes,
            state,
            port: Number(port),
            timeoutMs: SIGN_IN_TIMEOUT_MS,
            signal,
            progress: (message) => progress.update(message),
          }).then((code) => {
            if (!code) {
              throw new Error("No paired computer completed Google sign-in");
            }
            return code;
          })
        : undefined;
    void relay?.catch(() => {});
    if (chatLogin) {
      await withOAuthLoginAbort(ctx.openUrl(url), signal);
    } else {
      await withOAuthLoginAbort(handlers.onAuth({ url }), signal);
    }
    // A browser on this host, an SSH tunnel, a paste or a paired computer: the first answer
    // wins. The person's cancel at the prompt ends every wait; a failed relay leaves the others.
    const redirect = waitForOAuthRedirect({
      server,
      paste: chatPaste
        ? () => chatPaste
        : async (pasteSignal) => {
            // Google's "Access blocked" page never redirects. Its address has no code, so the
            // prompt accepts it here and the sign-in ends with the API-key step instead.
            const accessBlocked = (value: string) => {
              const page = URL.parse(value.trim().replace(/^["'`]|["'`]$/g, ""));
              return (
                page?.hostname === "accounts.google.com" &&
                page.pathname.startsWith("/signin/oauth/error")
              );
            };
            const input = await ctx.prompter.text({
              message: pastePrompt,
              placeholder: `${redirectUri}?code=...&state=...`,
              signal: pasteSignal,
              validate: (value) => {
                if (accessBlocked(value)) {
                  return undefined;
                }
                try {
                  parseOAuthAuthorizationInput(value, { state, signInUrl: url });
                  return undefined;
                } catch (error) {
                  return error instanceof Error ? error.message : String(error);
                }
              },
            });
            if (accessBlocked(input)) {
              // Restart recovery. The CLI's start-again command offers "Gemini API key"; in the
              // Models dialog, restart reruns this sign-in and Close leads back to that choice.
              throw new ProviderAuthFailure("grant_rejected", {
                providerDetail: ACCESS_BLOCKED_NOTE,
              });
            }
            return input;
          },
      expectedState: state,
      signInUrl: url,
      signal,
    }).then((callback) =>
      callback.type === "oauth_error"
        ? parseOAuthAuthorizationInput(`?error=${encodeURIComponent(callback.error)}`, { state })
            .code
        : callback.code,
    );
    const code = await withOAuthLoginAbort(
      relay ? Promise.race([redirect, relay.catch(() => new Promise<never>(() => {}))]) : redirect,
      signal,
    );
    pasteAbort.abort();
    await server?.close();
    // The link step ended the first progress line before the paste prompt opened.
    progress.stop();
    progress = ctx.prompter.progress("Connecting your Google AI subscription…");
    const result = await exchangeCode(ctx, { code, verifier, redirectUri, nonce, client });
    const email = result.profiles[0]?.credential.email;
    progress.stop(connectedMessage(email));
    return result;
  } catch (error) {
    progress.stop();
    throw error;
  } finally {
    pasteAbort.abort();
    await server?.close();
  }
}

/** Refreshes inside core's per-profile refresh claim; persists the rotated DPoP nonce. */
export async function refreshGooglePlanCredential(
  credential: OAuthCredential,
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<OAuthCredential> {
  const env = options.env ?? process.env;
  if (!credential.dpop) {
    throw createOAuthRefreshError(
      "This Google sign-in is not bound to this device. Sign in with Google again.",
      { version: 1, phase: "before-dispatch", outcome: "rejected", reason: "invalid_grant" },
    );
  }
  // Read at refresh time: the env override can change between sign-in and refresh.
  const client = resolveGooglePlanRefreshClient(credential, env);
  if (!client) {
    throw createOAuthRefreshError(
      "This Google sign-in came from a Google client this build of Guild doesn't have. Sign in with Google again.",
      { version: 1, phase: "before-dispatch", outcome: "rejected", reason: "invalid_client" },
    );
  }
  const key = createPrivateKey({ key: credential.dpop.jwk, format: "jwk" });
  const token = await requestToken({
    form: {
      grant_type: "refresh_token",
      refresh_token: credential.refresh,
      ...clientForm(client),
    },
    key,
    nonce: credential.dpop.nonce,
  });
  if (token.scope !== undefined && !hasPlanScope(token.scope)) {
    throw createOAuthRefreshError(
      'Google sign-in no longer grants the Gemini permission. When you sign in again, keep "Use your Google Account to access generative AI capabilities" checked.',
      {
        version: 1,
        phase: "after-token-response",
        outcome: "rejected",
        status: 200,
        reason: "invalid_scope",
      },
    );
  }
  return {
    ...credential,
    access: token.access,
    refresh: token.refresh ?? credential.refresh,
    expires: token.expires,
    clientId: client.clientId,
    ...(token.refreshExpiresAt ? { refreshExpiresAt: token.refreshExpiresAt } : {}),
    dpop: { jwk: credential.dpop.jwk, ...(token.nonce ? { nonce: token.nonce } : {}) },
  };
}

export const GOOGLE_PLAN_METHOD_LABEL = "Sign in with Google (AI subscription)";

function isSignInTimeout(error: unknown) {
  return (
    (error instanceof ProviderAuthFailure && error.reason === "timed_out") ||
    (error instanceof Error && error.message === "OAuth callback timeout")
  );
}

export const googlePlanAuthMethod: ProviderAuthMethod = {
  id: "oauth",
  label: GOOGLE_PLAN_METHOD_LABEL,
  hint: "Use your Google AI subscription",
  kind: "oauth",
  // Google's "Access blocked" page never returns to the app, so that sign-in can only time out.
  run: async (ctx) =>
    await signIn(ctx).catch((error: unknown) => {
      throw isSignInTimeout(error)
        ? new ProviderAuthFailure("timed_out", { providerDetail: TIMED_OUT_NOTE, cause: error })
        : error;
    }),
  // A sign-in to the same Google account (`sub`) keeps the account's saved name. The `sub`
  // comes from an ID token whose audience and nonce were checked for this sign-in.
  matchesPersonalAccount: (credential, existing) =>
    credential.type === "oauth" &&
    existing.type === "oauth" &&
    credential.provider === "google" &&
    existing.provider === "google" &&
    Boolean(credential.accountId?.trim() && credential.accountId === existing.accountId),
};
