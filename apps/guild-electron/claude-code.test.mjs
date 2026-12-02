import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkApprovalCode,
  claudeCodeCandidates,
  claudeCodeEnv,
  findApproveURL,
  findClaudeCode,
  findSetupToken,
  setupTokenCommand,
} from "./claude-code.mjs";

test("Claude Code is looked for where its installers put it, in that order", () => {
  assert.deepEqual(claudeCodeCandidates("/Users/x"), [
    "/Users/x/.local/bin/claude",
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    "/Users/x/.claude/local/claude",
  ]);
  assert.equal(findClaudeCode("/Users/x", (file) => file === "/usr/local/bin/claude"), "/usr/local/bin/claude");
  assert.equal(findClaudeCode("/Users/x", () => false), undefined);
  assert.equal(findClaudeCode("relative", () => true), undefined);
});

test("claude setup-token runs in a wide pseudo-terminal fed through a real pipe, with the path quoted", () => {
  const { file, args } = setupTokenCommand("/Users/o'neil/.local/bin/claude");
  assert.equal(file, "/bin/bash");
  assert.match(args[1], /\/usr\/bin\/script -q \/dev\/null \/bin\/sh -c "\$0" "\$@" <&3/);
  assert.match(args[2], /stty cols 1000/);
  // The path is an argument, never part of a shell string.
  assert.deepEqual(args.slice(3), ["/Users/o'neil/.local/bin/claude", "setup-token"]);
  const env = claudeCodeEnv("/opt/homebrew/bin/claude", { HOME: "/Users/x", SECRET: "no" });
  assert.equal(env.HOME, "/Users/x");
  assert.equal(env.SECRET, undefined);
  assert.ok(env.PATH.startsWith("/opt/homebrew/bin:"));
});

test("the token and the approval address are read through terminal codes", () => {
  const token = "sk-ant-oat01-" + "Ab_9-".repeat(20);
  const output =
    "\u001b[2J\u001b[1mOpening browser to sign in…\u001b[22m\r\n" +
    "Browser didn't open? https://claude.ai/oauth/authorize?code=true&client_id=x\r\n" +
    "\u001b[32m✓\u001b[39m Long-lived authentication token created successfully!\r\n" +
    "Your OAuth token (valid for 1 year):\r\n\u001b[33m" + token + "\u001b[39m\r\n";
  assert.equal(findSetupToken(output), token);
  assert.equal(findApproveURL(output), "https://claude.ai/oauth/authorize?code=true&client_id=x");
  assert.equal(findSetupToken("no token here"), undefined);
  assert.equal(findApproveURL("https://evil.example/claude.ai/oauth"), undefined);
  assert.equal(findApproveURL("https://claude.ai/settings"), undefined);
});

test("a code from the browser is checked before it is typed into Claude Code", () => {
  assert.deepEqual(checkApprovalCode("  abc_DEF-123#state-9  "), { value: "abc_DEF-123#state-9" });
  assert.match(checkApprovalCode("").error, /Paste the code/);
  assert.match(checkApprovalCode("abc\rrm -rf").error, /doesn’t look like/);
  assert.match(checkApprovalCode("x".repeat(600)).error, /doesn’t look like/);
});

test("the output Claude Code 2.1.319 really prints is read: approval page, then the paste prompt", () => {
  // Recorded from `claude setup-token` under this command (state and challenge shortened).
  const output =
    "\u001b[?25l\u001b[2mThis\u001b[1Cwill\u001b[1Cguide\u001b[1Cyou\u001b[22m\r\n" +
    "Browser didn't open? Use the url below to sign in (c to copy)\r\n\r\n" +
    "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code" +
    "&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=c&code_challenge_method=S256&state=s\r\n" +
    "Paste\u001b[1Ccode\u001b[1Chere\u001b[1Cif\u001b[1Cprompted\u001b[1C>";
  assert.equal(new URL(findApproveURL(output)).hostname, "claude.com");
  assert.equal(findSetupToken(output), undefined);
});
