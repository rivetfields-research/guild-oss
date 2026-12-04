// The welcome page renders the app's views and sends the person's choices back.
const bridge = globalThis.guildWelcome;
const byId = (id) => document.getElementById(id);
const element = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const usable = (spec) => spec && typeof spec.label === "string" && typeof spec.action === "string";

const simple = byId("simple");
const connect = byId("connect");
const accounts = byId("accounts");
const secret = byId("secret");
const model = byId("model");
const computer = byId("computer");
const primary = byId("primary");
const secondary = byId("secondary");

function showSimple(view, changed) {
  if (!view || typeof view.title !== "string" || typeof view.text !== "string") return;
  byId("title").textContent = view.title;
  byId("detail").textContent = view.text;
  for (const [button, spec] of [[primary, view.primary], [secondary, view.secondary]]) {
    button.hidden = !usable(spec);
    button.textContent = button.hidden ? "" : spec.label;
    button.dataset.action = button.hidden ? "" : spec.action;
  }
  byId("busy").hidden = view.busy !== true;
  if (changed && !primary.hidden) primary.focus();
}

const connectRows = byId("connect-rows");
const localRows = byId("local-rows");
const connectLinks = byId("connect-links");
const connectStart = byId("connect-start");

function actionButton(label, action, className = "row-button") {
  const button = element("button", { type: "button", className, textContent: label });
  button.dataset.action = action;
  button.addEventListener("click", (event) => {
    if (event.isTrusted) bridge.action(action);
  });
  return button;
}

function sendSecret(input, form, provider = "", extra = {}) {
  const value = input.value;
  input.value = "";
  bridge.secret({ form, provider, value, ...extra });
}

// Claude Code can ask for the browser approval code. The setup-token fallback accepts a full token.
function tokenForm(row, typed) {
  const code = row.state === "code";
  const form = element("form", { className: "row-form", autocomplete: "off", noValidate: true });
  const input = element("input", {
    id: "claude-token",
    type: "password",
    spellcheck: false,
    autocomplete: "off",
    autocapitalize: "off",
    maxLength: 4096,
    placeholder: code ? "Code from your browser" : "sk-ant-oat01-…",
    value: typed,
  });
  input.setAttribute("aria-label", code ? "Code from your browser" : "Claude token");
  form.append(input, element("button", { type: "submit", className: "go", textContent: "Connect" }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.isTrusted) sendSecret(input, code ? "claude-code" : "claude");
  });
  return form;
}

function showProviderRows(container, rows, typed) {
  container.replaceChildren();
  for (const row of rows ?? []) {
    const line = element("div", { className: "provider" });
    const top = element("div", { className: "provider-top" });
    const words = element("span", { className: "words" });
    words.append(element("span", { className: "name", textContent: row.label }));
    if (row.text) words.append(element("span", { className: "text", textContent: row.text }));
    if (row.instructions) words.append(element("span", { className: "text", textContent: row.instructions }));
    if (row.code) {
      const code = element("code", { className: "device-code", textContent: row.code });
      code.setAttribute("aria-label", "Device code " + row.code);
      words.append(code);
    }
    if (row.error) {
      const error = element("span", { className: "error", textContent: row.error });
      error.setAttribute("role", "alert");
      words.append(error);
    }
    if (row.reopen && row.state === "waiting") {
      words.append(actionButton("Open sign-in page", "connect-reopen-" + row.id, "inline-link"));
    }
    if (row.install) words.append(actionButton("Get Claude Code", "connect-get-claude", "inline-link"));
    top.append(words);
    if (row.state === "idle") {
      const button = actionButton(row.button ?? "Connect", "connect-" + row.id);
      button.setAttribute("aria-label", button.textContent + " " + row.label);
      top.append(button);
    } else if (row.state === "waiting" || row.state === "code") {
      const button = actionButton("Cancel", "connect-cancel-" + row.id, "row-button quiet-button");
      button.setAttribute("aria-label", "Cancel " + row.label + " sign-in");
      top.append(element("span", { className: "busy small" }), button);
    } else if (row.state === "busy") {
      top.append(element("span", { className: "busy small" }));
    } else if (row.state === "connected") {
      top.append(element("span", { className: "state on", textContent: "Connected" }));

    }
    line.append(top);
    if (row.id === "claude" && (row.state === "form" || row.state === "code")) line.append(tokenForm(row, typed));
    container.append(line);
  }
  container.parentElement.hidden = container.children.length === 0;
}

function showConnect(view, changed) {
  const heading = byId("connect-title");
  heading.textContent = view.title ?? "Connect a model";
  byId("connect-lead").textContent = view.lead ?? "";
  byId("connect-back").textContent = view.back ?? "Back";
  const typing = byId("claude-token");
  const hadFocus = typing === document.activeElement;
  const focusedAction = connect.contains(document.activeElement) ? document.activeElement.dataset.action : undefined;

  showProviderRows(connectRows, view.rows, typing?.value ?? "");
  showProviderRows(localRows, view.localRows);
  connectLinks.replaceChildren();
  for (const link of view.links ?? []) {
    connectLinks.append(actionButton(link.label, link.action, "key-button"));
  }
  byId("connect-keys").hidden = connectLinks.children.length === 0;
  connectStart.textContent = view.start?.label ?? "Continue";
  connectStart.disabled = view.start?.enabled !== true;

  const token = byId("claude-token");
  if (token && (hadFocus || !typing)) {
    token.focus();
  } else if (changed) {
    heading.focus();
  } else if (focusedAction) {
    [...connect.querySelectorAll("button[data-action]")]
      .find((button) => button.dataset.action === focusedAction)
      ?.focus();
  }
}

const accountList = byId("accounts-list");
const accountKindNames = {
  subscription: "Subscription",
  "api-key": "API key",
  local: "Local model",
};

function showAccounts(view, changed) {
  const heading = byId("accounts-title");
  const rows = view.rows ?? [];
  const busy = Boolean(view.loading || view.busy);
  const focusedRow = accountList.contains(document.activeElement);
  byId("accounts-notice").textContent = view.loading ? "Loading accounts…" : view.notice ?? "";
  showError("accounts-error", view.error);
  accountList.hidden = rows.length === 0;
  byId("accounts-empty").hidden = busy || rows.length !== 0 || Boolean(view.error);
  byId("accounts-model").textContent = view.defaultModel?.label ?? view.defaultModel?.id ?? "No model selected";
  byId("accounts-change-model").disabled = busy || rows.length === 0;
  byId("accounts-connect").disabled = busy;
  byId("accounts-close").disabled = Boolean(view.busy);
  byId("accounts-sign-out-all").disabled =
    busy || (rows.length ? rows.every((row) => row.removable === false) : Boolean(view.error));

  accountList.replaceChildren();
  for (const row of rows) {
    const kind = accountKindNames[row.kind];
    const subscription = row.kind === "subscription";
    const item = element("li", { className: "provider provider-top" });
    const words = element("span", { className: "words" });
    words.append(
      element("span", { className: "name", textContent: row.name }),
      element("span", { className: "text", textContent: row.label ? kind + " · " + row.label : kind }),
    );
    item.append(words);
    accountList.append(item);
    if (row.removable === false) continue;
    const button = element("button", {
      type: "button",
      className: "row-button quiet-button",
      textContent: subscription ? "Sign out" : "Remove",
      disabled: busy,
    });
    const action = subscription ? "Sign out of " + row.name : "Remove " + row.name + " " + kind;
    button.setAttribute("aria-label", row.label ? action + ", " + row.label : action);
    button.addEventListener("click", (event) => {
      if (event.isTrusted) bridge.removeAccount(row.id);
    });
    item.append(button);
  }
  showGoogle(view.google, Boolean(view.busy));
  if (changed || focusedRow) heading.focus();
}

// Google (Gmail, Calendar, Drive) through gog. Links and files stay in the app: the page only
// names a step, and the app opens that step's fixed page or the file picker.
const googleSteps = byId("google-steps");
const googleGuide = byId("google-guide");
let googleGuideTouched = false;
let googleGuideAuto;

function googleStatus(google) {
  if (google.installed === false) return "gog isn’t installed";
  if (google.installed === undefined || google.checking) return "Checking…";
  if (google.accounts.length) return "Connected · " + google.accounts.join(", ");
  return google.clientReady ? "Not connected yet · OAuth client saved" : "Not connected";
}

function showGoogle(google, busy) {
  if (!google) return;
  const installed = google.installed === true;
  const working = Boolean(google.working);
  byId("google-status").textContent = googleStatus(google);
  byId("google-check").disabled = busy || working || Boolean(google.checking);
  byId("google-install").hidden = google.installed !== false;
  byId("google-install-command").textContent = google.installCommand ?? "";
  googleGuide.hidden = !installed;
  if (!googleGuideTouched) {
    googleGuideAuto = installed && !google.clientReady && !google.accounts.length;
    googleGuide.open = googleGuideAuto;
  }
  byId("google-choose-file").disabled = busy || working;
  byId("google-chief").disabled = busy || working;
  byId("google-form").hidden = !installed || !google.clientReady || google.working === "sign-in";
  byId("google-sign-in").disabled = busy || working;
  byId("google-working").hidden = google.working !== "sign-in";
  byId("google-reopen").hidden = !google.reopen;
  byId("google-notice").textContent = google.notice ?? "";
  showError("google-error", google.error);
  if (googleSteps.childElementCount !== google.steps.length) {
    googleSteps.replaceChildren(
      ...google.steps.map((step) => {
        const item = element("li");
        item.append(
          element("span", { textContent: step.title }),
          element("span", { className: "text", textContent: step.text }),
          actionButton(step.link, "google-open-" + step.id, "inline-link"),
        );
        return item;
      }),
    );
  }
}

const secretForm = byId("secret-form");
const secretInput = byId("secret-input");
const secretProviders = byId("secret-providers");
const azureFields = byId("azure-fields");
const azureEndpoint = byId("azure-endpoint");
const azureDeployment = byId("azure-deployment");
const azureApi = byId("azure-api");
let secretKind;

function showError(id, error) {
  const node = byId(id);
  node.textContent = typeof error === "string" ? error : "";
  node.hidden = !node.textContent;
}

function fillPicker(picker, options, selected) {
  picker.replaceChildren();
  for (const { id, label } of options) {
    picker.append(element("option", { value: id, textContent: label }));
  }
  if (options.some(({ id }) => id === selected)) picker.value = selected;
}

function showAzureFields() {
  const azure = secretKind === "key" && secretProviders.value === "microsoft-foundry";
  azureFields.hidden = !azure;
  for (const field of [azureEndpoint, azureDeployment, azureApi]) {
    field.disabled = !azure;
    field.required = azure;
  }
}

function showSecret(view, changed) {
  const kind = view.form === "claude" ? "claude" : "key";
  const newForm = changed || secretKind !== kind;
  secretKind = kind;
  const secretGo = byId("secret-go");
  const retry = view.error && (byId("secret-error").textContent !== view.error || document.activeElement === secretGo);
  byId("secret-title").textContent = view.title ?? "Paste an API key";
  byId("secret-lead").textContent = view.lead ?? "";
  byId("secret-label").textContent = view.label ?? "API key";
  showError("secret-error", view.error);
  const providers = view.providers ?? [];
  // The engine can publish more provider choices while someone is typing a key.
  const selected = newForm || retry ? view.provider : secretProviders.value || view.provider;
  fillPicker(secretProviders, providers, selected);
  secretProviders.hidden = byId("secret-provider-label").hidden = providers.length === 0;
  if (newForm || retry) {
    if (typeof view.endpoint === "string") azureEndpoint.value = view.endpoint;
    if (typeof view.deployment === "string") azureDeployment.value = view.deployment;
    if (view.api === "openai-completions" || view.api === "openai-responses") azureApi.value = view.api;
  }
  showAzureFields();
  secretGo.disabled = secretKind === "key" && providers.length === 0;
  if (newForm) secretInput.value = "";
  if (retry || (newForm && secretProviders.hidden)) secretInput.focus();
  else if (newForm) secretProviders.focus();
}

const modelForm = byId("model-form");
const modelPicker = byId("model-picker");
const modelGo = byId("model-go");
let modelOptions = [];

function showSelectedModel() {
  const note = byId("model-detail");
  note.textContent = modelOptions.find(({ id }) => id === modelPicker.value)?.text ?? "";
  note.hidden = !note.textContent;
}

function showModel(view, changed) {
  const heading = byId("model-title");
  heading.textContent = view.title ?? "Choose a default model";
  byId("model-lead").textContent = view.lead ?? "";
  const selected = !changed && modelPicker.value ? modelPicker.value : view.selected;
  modelOptions = view.models ?? [];
  fillPicker(modelPicker, modelOptions, selected);
  modelPicker.disabled = Boolean(view.busy);
  byId("model-back").disabled = Boolean(view.busy) && !view.loading;
  modelGo.disabled = Boolean(view.busy) || modelOptions.length === 0;
  modelGo.textContent = view.loading ? "Finding models…" : view.busy ? "Saving…" : view.saveLabel ?? "Continue";
  showSelectedModel();
  showError("model-error", view.error);
  if (changed && view.busy) heading.focus();
  else if (changed || view.error || (!view.busy && document.activeElement === heading)) modelPicker.focus();
}

const computerRows = byId("computer-rows");
const computerActions = new Set(["allow-screen", "allow-access"]);

function showComputer(view, changed) {
  const heading = byId("computer-title");
  heading.textContent = view.title;
  byId("computer-lead").textContent = view.lead;
  byId("computer-note").textContent = view.note;
  byId("computer-done").textContent = view.done ?? "Done";
  byId("computer-skip").textContent = view.skip ?? "Skip for now";
  computerRows.replaceChildren();
  for (const row of view.rows ?? []) {
    if (!computerActions.has(row.action)) continue;
    const line = element("div", { className: "permission" });
    const words = element("span", { className: "words" });
    words.append(
      element("span", { className: "name", textContent: row.label }),
      element("span", { className: "text", textContent: row.text }),
    );
    line.append(words);
    if (row.allowed) {
      line.append(element("span", { className: "state on", textContent: "Allowed" }));
    } else {
      const button = actionButton("Open Settings", row.action, "");
      button.setAttribute("aria-label", "Open " + row.label + " settings");
      line.append(button);
    }
    computerRows.append(line);
  }
  if (changed) heading.focus();
}

const screens = new Map([
  ["simple", [simple, showSimple]],
  ["connect", [connect, showConnect]],
  ["accounts", [accounts, showAccounts]],
  ["secret", [secret, showSecret]],
  ["model", [model, showModel]],
  ["computer", [computer, showComputer]],
]);
let currentScreen;
function show(view) {
  const kind = screens.has(view?.kind) ? view.kind : "simple";
  const changed = currentScreen !== kind;
  if (changed && currentScreen === "secret") secretInput.value = "";
  currentScreen = kind;
  for (const [name, [screen, render]] of screens) {
    screen.hidden = name !== kind;
    if (!screen.hidden) render(view, changed);
  }
}

if (bridge) {
  bridge.onView(show);
  for (const button of [primary, secondary]) {
    button.addEventListener("click", (event) => {
      if (event.isTrusted && button.dataset.action) bridge.action(button.dataset.action);
    });
  }
  const press = (id, action) => {
    byId(id).addEventListener("click", (event) => {
      if (event.isTrusted) bridge.action(action);
    });
  };
  press("secret-back", "secret-back");
  press("connect-back", "setup-back");
  press("connect-start", "connect-start");
  press("accounts-close", "accounts-close");
  press("accounts-connect", "accounts-connect");
  press("accounts-change-model", "accounts-change-model");
  press("accounts-sign-out-all", "accounts-sign-out-all");
  press("google-check", "google-check");
  press("google-copy-install", "google-copy-install");
  press("google-choose-file", "google-choose-file");
  press("google-chief", "google-chief");
  press("google-reopen", "google-reopen");
  press("google-cancel", "google-cancel");
  // Once the person opens or closes the guide, it stays as they left it.
  googleGuide.addEventListener("toggle", () => {
    if (googleGuide.open !== googleGuideAuto) googleGuideTouched = true;
  });
  byId("google-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.isTrusted && !byId("google-sign-in").disabled) bridge.googleSignIn(byId("google-email").value);
  });
  press("model-back", "model-back");
  press("computer-done", "computer-done");
  press("computer-skip", "computer-skip");
  secretProviders.addEventListener("change", showAzureFields);
  secretForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!event.isTrusted) return;
    const extra = azureFields.hidden ? {} : {
      endpoint: azureEndpoint.value,
      deployment: azureDeployment.value,
      api: azureApi.value,
    };
    sendSecret(secretInput, secretKind, secretProviders.value, extra);
  });
  modelPicker.addEventListener("change", showSelectedModel);
  modelForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.isTrusted && !modelGo.disabled && modelPicker.value) bridge.model(modelPicker.value);
  });
  bridge.ready();
}
