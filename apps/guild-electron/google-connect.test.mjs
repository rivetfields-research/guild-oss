import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  checkClientFile,
  checkEmail,
  CLIENT_FILE_MAX_BYTES,
  findGog,
  GOG_CANDIDATES,
  gogCommands,
  gogEnv,
  gogError,
  GOOGLE_SERVICES,
  GOOGLE_STEPS,
  googleView,
  INSTALL_COMMAND,
  parseGogAccounts,
  parseGogClients,
  redact,
  runGog,
  signInStage,
  signInURL,
  startGogSignIn,
  stepURL,
} from "./google-connect.mjs";

// Fixture values only: shaped like Google's, never real.
const SECRET = "GOCSPX-fixtureSecretValue_123";
const desktopClient = {
  installed: {
    client_id: "1234567890-abcdefghijklmnop.apps.googleusercontent.com",
    project_id: "guild-fixture",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    client_secret: SECRET,
    redirect_uris: ["http://localhost"],
  },
};

test("gog is found where Homebrew installs it, or reported missing", () => {
  assert.deepEqual(GOG_CANDIDATES, ["/opt/homebrew/bin/gog", "/usr/local/bin/gog"]);
  assert.equal(findGog((file) => file === "/usr/local/bin/gog"), "/usr/local/bin/gog");
  assert.equal(findGog(() => true), "/opt/homebrew/bin/gog");
  assert.equal(findGog(() => false), undefined);
  assert.equal(INSTALL_COMMAND, "brew install gogcli");
});

test("gog runs with the person's home and a short PATH that still finds open(1)", () => {
  const env = gogEnv("/opt/homebrew/bin/gog", {
    HOME: "/Users/fixture",
    USER: "fixture",
    GOG_ACCESS_TOKEN: "ya29.fixture",
    NODE_OPTIONS: "--inspect",
  });
  assert.equal(env.HOME, "/Users/fixture");
  assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(env.GOG_ACCESS_TOKEN, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.LOGNAME, undefined);
});

test("status comes from gog's read-only JSON listings", () => {
  assert.deepEqual(gogCommands.accounts(), ["auth", "list", "--json", "--no-input"]);
  assert.deepEqual(gogCommands.clients(), ["auth", "credentials", "list", "--json", "--no-input"]);
  assert.deepEqual(parseGogAccounts('{"accounts":[]}'), []);
  assert.deepEqual(
    parseGogAccounts(
      JSON.stringify({
        accounts: [
          { email: "member@example.test", client: "default", services: ["gmail"], auth: "oauth" },
          { email: "not an email", auth: "oauth" },
          { auth: "oauth" },
          null,
        ],
      }),
    ),
    ["member@example.test"],
  );
  assert.throws(() => parseGogAccounts("No tokens stored"));
  assert.throws(() => parseGogAccounts('{"accounts":{}}'));
  assert.equal(parseGogClients('{"clients":[]}'), false);
  assert.equal(parseGogClients('{"clients":[{"client":"default","default":true}]}'), true);
  assert.throws(() => parseGogClients(""));
});

test("only a Desktop app OAuth client file is accepted", () => {
  const text = JSON.stringify(desktopClient);
  assert.deepEqual(checkClientFile(text), { text });
  const rejected = [
    "",
    "   ",
    "not json",
    "[]",
    "null",
    JSON.stringify({ web: desktopClient.installed }),
    JSON.stringify({ installed: { ...desktopClient.installed, client_id: undefined } }),
    JSON.stringify({ installed: { ...desktopClient.installed, client_id: "1234" } }),
    JSON.stringify({ installed: { ...desktopClient.installed, client_id: "x.apps.googleusercontent.com.evil.test" } }),
    JSON.stringify({ installed: { ...desktopClient.installed, client_secret: "" } }),
    JSON.stringify({ type: "service_account", client_id: "1", private_key: "fixture" }),
    JSON.stringify({ ...desktopClient, padding: "x".repeat(CLIENT_FILE_MAX_BYTES) }),
    undefined,
  ];
  for (const value of rejected) {
    const result = checkClientFile(value);
    assert.equal(typeof result.error, "string", String(value).slice(0, 40));
    assert.equal(result.text, undefined);
    assert.ok(!result.error.includes(SECRET));
  }
  assert.match(checkClientFile(JSON.stringify({ web: desktopClient.installed })).error, /Desktop app/);
});

test("the client goes to gog on stdin and sign-in uses a checked email in an argument array", () => {
  assert.deepEqual(gogCommands.saveClient(), ["auth", "credentials", "set", "-", "--no-input"]);
  assert.deepEqual(gogCommands.signIn("  member@example.test "), [
    "auth",
    "add",
    "member@example.test",
    "--services",
    "gmail,calendar,drive,contacts,docs,sheets",
    "--timeout",
    "5m",
  ]);
  assert.deepEqual(GOOGLE_SERVICES, ["gmail", "calendar", "drive", "contacts", "docs", "sheets"]);
  for (const bad of ["", "member", "--help", "a@b", "member@example.test; rm -rf ~", "$(whoami)@x.test", "a b@x.test", 7]) {
    assert.equal(checkEmail(bad), undefined, String(bad));
    assert.throws(() => gogCommands.signIn(bad), String(bad));
  }
});

test("each guide step opens one fixed Google Cloud page", () => {
  assert.deepEqual(
    GOOGLE_STEPS.map(({ id }) => id),
    ["project", "apis", "consent", "audience", "client"],
  );
  for (const step of GOOGLE_STEPS) {
    const url = new URL(stepURL("google-open-" + step.id));
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, "console.cloud.google.com");
  }
  const apis = new URL(stepURL("google-open-apis"));
  assert.equal(apis.pathname, "/flows/enableapi");
  for (const api of ["gmail.googleapis.com", "calendar-json.googleapis.com", "drive.googleapis.com"]) {
    assert.ok(apis.searchParams.get("apiid").split(",").includes(api), api);
  }
  // Step 4 publishes the app (no 7-day sign-in expiry); a test user is only the fallback.
  const publish = GOOGLE_STEPS.find(({ id }) => id === "audience");
  assert.match(publish.title, /Publish/);
  assert.match(publish.text, /Publish app/);
  assert.match(publish.text, /7 days/);
  assert.match(publish.text, /hasn’t verified/);
  assert.match(publish.text, /Only if .*Test users/);
  assert.equal(GOOGLE_STEPS.some(({ text }) => /Leave the app in Testing/.test(text)), false);
  assert.equal(stepURL("google-open-https://evil.test"), undefined);
  assert.equal(stepURL("google-open-"), undefined);
  assert.equal(stepURL("connect-chatgpt"), undefined);
  // The window gets the steps' words, never their addresses.
  const view = googleView({ installed: true, url: "https://accounts.google.com/o/oauth2/auth?x=1" });
  assert.equal(JSON.stringify(view).includes("https://"), false);
  assert.equal(view.reopen, true);
});

test("sign-in progress and the sign-in page come from gog's own output", () => {
  assert.equal(signInStage(""), "starting");
  const browser =
    "Google sign-in requires a Google Account\nOpening browser for authorization…\nIf the browser doesn't open, visit this URL:\nhttps://accounts.google.com/o/oauth2/auth?client_id=1-x.apps.googleusercontent.com&state=abc\n";
  assert.equal(signInStage(browser), "browser");
  assert.equal(
    signInURL(browser),
    "https://accounts.google.com/o/oauth2/auth?client_id=1-x.apps.googleusercontent.com&state=abc",
  );
  assert.equal(signInStage(browser + "Authorization received. Finishing…\n"), "finishing");
  assert.equal(signInStage(browser + "email\tmember@example.test\nservices\tgmail\n"), "done");
  assert.equal(signInURL("visit https://evil.test/accounts.google.com"), undefined);
  assert.equal(signInURL("visit https://user:pw@accounts.google.com/"), undefined);
});

test("gog failures are shown as one plain line with secrets and tokens removed", () => {
  const leaky = [
    "Google sign-in requires a Google Account or Google Workspace account",
    `oauth2: "invalid_client" client_secret=${SECRET} refresh_token: 1//0fixtureRefresh ya29.fixtureAccess https://oauth2.googleapis.com/token?code=4/fixture`,
  ].join("\n");
  const message = gogError(leaky);
  for (const secret of [SECRET, "1//0fixtureRefresh", "ya29.fixtureAccess", "4/fixture"]) {
    assert.ok(!message.includes(secret), secret);
  }
  assert.ok(message.startsWith("Sign-in didn’t finish: "));
  assert.ok(!redact(`"client_secret": "${SECRET.slice(7)}"`).includes(SECRET.slice(7)));
  assert.match(gogError("Error: oauth2: access_denied"), /published/);
  assert.match(gogError("authorized as other@example.test, expected member@example.test"), /different Google account/);
  assert.match(gogError("context deadline exceeded"), /timed out/);
  assert.match(gogError("keychain access: denied"), /Keychain/);
  assert.equal(gogError(""), "Sign-in didn’t finish. Try again.");
  assert.ok(gogError("bad file", { kind: "client" }).startsWith("gog couldn’t save the client"));
  assert.ok(gogError("x".repeat(1000)).length < 240);
});

test("short gog commands run with execFile, no shell, and the client text on stdin", async () => {
  const calls = [];
  const fakeExecFile = (file, args, options, callback) => {
    const stdin = new PassThrough();
    let input = "";
    stdin.on("data", (chunk) => (input += chunk));
    stdin.on("end", () => {
      calls.push({ file, args, options, input });
      if (args[1] === "list") callback(null, '{"accounts":[]}', "");
      else callback(Object.assign(new Error("exit"), { code: 2 }), "", "bad client");
    });
    return { stdin };
  };
  const listed = await runGog("/opt/homebrew/bin/gog", gogCommands.accounts(), { run: fakeExecFile });
  assert.deepEqual(listed, { code: 0, stdout: '{"accounts":[]}', stderr: "" });
  const client = JSON.stringify(desktopClient);
  const saved = await runGog("/opt/homebrew/bin/gog", gogCommands.saveClient(), { input: client, run: fakeExecFile });
  assert.deepEqual(saved, { code: 2, stdout: "", stderr: "bad client" });
  assert.equal(calls[0].input, "");
  assert.equal(calls[1].input, client);
  for (const call of calls) {
    assert.equal(call.file, "/opt/homebrew/bin/gog");
    assert.ok(Array.isArray(call.args));
    assert.equal(call.options.shell, false);
    assert.ok(call.options.timeout > 0);
    assert.ok(!call.args.some((arg) => arg.includes(SECRET)));
  }
});

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: [],
    kill(signal) {
      this.killed.push(signal);
      queueMicrotask(() => child.emit("close", null));
    },
  });
  return child;
}

test("Sign in with Google spawns gog auth add without a shell and reports its progress", async () => {
  const spawned = [];
  let child;
  const start = (file, args, options) => {
    spawned.push({ file, args, options });
    child = fakeChild();
    return child;
  };
  const seen = [];
  const running = startGogSignIn("/opt/homebrew/bin/gog", "member@example.test", {
    start,
    onOutput: (output) => seen.push(signInStage(output)),
  });
  child.stderr.write("Opening browser for authorization…\n");
  child.stderr.write("Authorization received. Finishing…\n");
  child.stdout.write("email\tmember@example.test\n");
  await new Promise((resolve) => setImmediate(resolve));
  child.emit("close", 0);
  const result = await running;
  assert.equal(result.code, 0);
  assert.equal(result.cancelled, false);
  assert.deepEqual(seen, ["browser", "finishing", "done"]);
  assert.equal(spawned[0].file, "/opt/homebrew/bin/gog");
  assert.deepEqual(spawned[0].args, gogCommands.signIn("member@example.test"));
  assert.equal(spawned[0].options.shell, false);
  assert.deepEqual(spawned[0].options.stdio, ["ignore", "pipe", "pipe"]);
  assert.throws(() => startGogSignIn("/opt/homebrew/bin/gog", "--help", { start }));
  assert.equal(spawned.length, 1);
});

test("Cancel stops the running gog sign-in", async () => {
  let child;
  const abort = new AbortController();
  const running = startGogSignIn("/opt/homebrew/bin/gog", "member@example.test", {
    signal: abort.signal,
    start: () => (child = fakeChild()),
  });
  abort.abort();
  const result = await running;
  assert.deepEqual(child.killed, ["SIGTERM"]);
  assert.equal(result.cancelled, true);
});
