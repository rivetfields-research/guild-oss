/**
 * Claude on this Mac, through Claude Code (Anthropic's app for the terminal).
 *
 * Anthropic lets apps like Guild use a Claude plan only through a long-lived token that
 * Claude Code makes with `claude setup-token`: it opens the browser to approve, then prints
 * the token. The engine's own "setup-token" sign-in only asks for that token to be pasted; it
 * never runs Claude Code. So Guild runs `claude setup-token` itself, reads the token from its
 * output, and hands it to the engine on stdin. The token is never logged or shown.
 *
 * Claude Code prints nothing and exits without a terminal, so it runs in a wide pseudo-terminal
 * (terminalCommand in engine-setup.mjs; the token is never wrapped across lines). Its input
 * pipe is how a code from the browser gets to Claude Code's "Paste code here if prompted" when
 * its own sign-in page did not open.
 *
 * Claude Code opens the approval page itself (its callback comes back to this Mac). The page it
 * prints is the fallback one, which shows a code to paste instead.
 */
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { plainOutput, terminalCommand } from "./engine-setup.mjs";

export { plainOutput };

/** Where Claude Code's installers put the `claude` command. */
export function claudeCodeCandidates(home) {
  return [
    path.join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(home, ".claude", "local", "claude"),
  ];
}

const runnable = (file) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The `claude` command on this Mac, or undefined when Claude Code is not installed. */
export function findClaudeCode(home, isRunnable = runnable) {
  if (typeof home !== "string" || !path.isAbsolute(home)) return undefined;
  return claudeCodeCandidates(home).find((file) => isRunnable(file));
}

/** The command that runs `claude setup-token` in a wide pseudo-terminal, fed through a pipe. */
export function setupTokenCommand(claude) {
  return terminalCommand([claude, "setup-token"]);
}

/** A code from the browser, checked before it is typed into Claude Code. */
export function checkApprovalCode(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { error: "Paste the code from your browser." };
  if (value.length > 512 || !/^[A-Za-z0-9_#.-]+$/.test(value)) return { error: "That doesn’t look like the code. Copy it again." };
  return { value };
}

/** The environment for Claude Code: the person's own home and a PATH that finds it. */
export function claudeCodeEnv(claude, base = process.env) {
  const env = {
    HOME: base.HOME,
    USER: base.USER,
    LOGNAME: base.LOGNAME,
    LANG: base.LANG ?? "en_US.UTF-8",
    TMPDIR: base.TMPDIR,
    TERM: "xterm-256color",
    COLUMNS: "1000",
    PATH: [path.dirname(claude), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

/** The setup token in Claude Code's output, if it printed one. */
export function findSetupToken(output) {
  const match = plainOutput(output).match(/sk-ant-oat01-[A-Za-z0-9_-]{20,}/);
  return match?.[0];
}

const approveHosts = new Set(["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"]);

/** The browser address Claude Code printed for approving the token, if there is one. */
export function findApproveURL(text) {
  for (const match of plainOutput(text).matchAll(/https:\/\/[^\s"'<>│|]+/g)) {
    try {
      const url = new URL(match[0]);
      if (approveHosts.has(url.hostname) && !url.username && !url.password && url.pathname.includes("oauth")) return url.href;
    } catch {
      // Not an address.
    }
  }
  return undefined;
}

export const CLAUDE_CODE_PAGE = "https://claude.com/claude-code";
