import { randomUUID } from "node:crypto";

// The driver exposes this per-run label to users alongside its session cursor.
export function createCuaSessionIdentity(env: NodeJS.ProcessEnv) {
  const guild = env.GUILD_DESKTOP === "1";
  return {
    publicSession: `${guild ? "Guild" : "openclaw"}-${randomUUID()}`,
    clientName: guild ? "guild-cua-computer" : "openclaw-cua-computer",
  };
}
