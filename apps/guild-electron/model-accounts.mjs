import { keyProviders, localRows, parseEngineJSON, SUBSCRIPTIONS } from "./device-connect.mjs";

const subscriptionNames = new Map(
  Object.values(SUBSCRIPTIONS).map(({ provider, label }) => [provider, label]),
);
const keyNames = new Map(keyProviders().map(({ id, label }) => [id, label]));
const emailAddress = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/u;

function accountLabel(profile, statusLabels) {
  const prefix = profile.profileId + "=";
  const hint = statusLabels
    ?.find((value) => typeof value === "string" && value.startsWith(prefix))
    ?.slice(prefix.length)
    .replace(/ \[(?:cooldown|disabled).*\]$/u, "");
  const oauthLabel = /^OAuth \((.+)\)$/u.exec(hint)?.[1];
  const email = [profile.email, oauthLabel].find(
    (value) => typeof value === "string" && emailAddress.test(value),
  );
  if (email) return email;
  if (profile.type !== "api_key") return profile.displayName;
  // Status masks show both ends of a key. Discard the prefix and any one-character
  // mask, which can represent a key whose entire value is one character.
  const suffix =
    /^[^\s]{8}\.\.\.([^\s]{8})$/u.exec(hint)?.[1] ??
    /^[^\s]{2}\.\.\.([^\s]{2})$/u.exec(hint)?.[1];
  return suffix ? "••••" + [...suffix].slice(-4).join("") : undefined;
}

export function parseAccountRows(text, status, config) {
  const auth = parseEngineJSON(text);
  if (auth?.unavailable || !Array.isArray(auth?.providers)) {
    throw new Error("Saved accounts could not be read");
  }
  const statusProviders = new Map(
    (status?.auth?.providers ?? []).map(({ provider, profiles }) => [provider, profiles?.labels]),
  );
  const configured = config.models?.providers ?? {};
  const locals = localRows({}).filter(({ id }) => Object.hasOwn(configured, id));
  const rows = [];
  for (const { provider, displayName, profiles, apiKey } of auth.providers) {
    if (typeof provider !== "string" || !Array.isArray(profiles)) {
      throw new Error("Saved account is invalid");
    }
    const keyName = keyNames.get(provider) ?? displayName ?? provider;
    for (const profile of profiles) {
      const { profileId, type, logoutSupported, source } = profile;
      if (logoutSupported !== true || source === "external") continue;
      if (
        typeof profileId !== "string" ||
        !profileId ||
        !["oauth", "token", "api_key"].includes(type)
      ) {
        throw new Error("Saved account is invalid");
      }
      // OpenRouter's browser sign-in is saved as a key in its dedicated account slot.
      const subscription =
        type !== "api_key" || (provider === "openrouter" && profileId === "openrouter:default");
      rows.push({
        profileId,
        provider,
        name: (subscription ? subscriptionNames.get(provider) : undefined) ?? keyName,
        kind: subscription ? "subscription" : "api-key",
        label: accountLabel(profile, statusProviders.get(provider)),
      });
    }
    if (locals.some(({ id }) => id === provider)) continue;
    if (apiKey?.source === "config") {
      const configProvider = Object.hasOwn(configured, provider)
        ? provider
        : Object.keys(configured).find((id) => id.trim().toLowerCase() === provider) ?? provider;
      rows.push({ provider, name: keyName, kind: "api-key", source: "config", configProvider });
    }
    if (apiKey?.source === "env") {
      rows.push({
        provider,
        name: keyName,
        kind: "api-key",
        source: "env",
        label: "Environment variable",
        removable: false,
      });
    }
  }
  for (const { id, label } of locals) {
    rows.push({ provider: id, name: label, kind: "local", configProvider: id });
  }
  return rows;
}

export function defaultProviderWasRemoved(defaultModel, removed, remaining) {
  const provider = defaultModel?.split("/", 1)[0];
  return removed.some((row) => row.provider === provider) &&
    !remaining.some((row) => row.provider === provider);
}
