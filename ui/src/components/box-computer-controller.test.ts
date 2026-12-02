/* @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { BoxComputerController, boxSocketUrl } from "./box-computer-controller.ts";

function fixture() {
  const disconnect = vi.fn();
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>): Promise<any> => {
    if (method === "mcp.app.view") {
      return { toolResult: { structuredContent: { box_id: "test-box" } } };
    }
    if (method === "mcp.app.launch") {
      return { viewId: "control-view" };
    }
    if (method === "chat.abort") {
      return { runIds: ["run-1"] };
    }
    if (method === "agent.wait") {
      return { status: "error" };
    }
    if (method === "mcp.app.callTool" && _params?.authorizeOnly === true) {
      return { authorized: true };
    }
    return { structuredContent: {}, isError: false };
  });
  const connect = vi.fn(async () => ({
    disconnect,
    disableInput: vi.fn(),
    setPresented: () => true,
    sendBackspace: vi.fn(),
    sendKeyboardEvent: vi.fn(),
    sendText: vi.fn(),
    setSizingMode: vi.fn(),
  }));
  const controller = new BoxComputerController({
    client: { request },
    target: { sessionKey: "agent:worker:test", agentId: "worker", viewId: "view-1" },
    serverName: "box",
    current: () => true,
    changed: vi.fn(),
    connect,
  });
  return { controller, request, disconnect };
}

it("waits for the worker to stop, orders human input, then resumes the same conversation", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  controller.act({ action: "click", x: 2, y: 3 });
  expect(request.mock.calls.some(([, p]) => p?.toolName === "computer_act")).toBe(false);
  await controller.takeOver();
  controller.type("human note");
  controller.act({ action: "click", x: 20, y: 30 });
  await controller.handBack();
  const operations = request.mock.calls.map(([m, p]) =>
    m === "mcp.app.callTool"
      ? p?.authorizeOnly
        ? "authorize input"
        : p?.toolName === "computer_act"
          ? p?.arguments
          : p?.toolName
      : m,
  );
  expect(operations).toEqual([
    "mcp.app.view",
    "box_view_token",
    "mcp.app.release",
    "chat.abort",
    "agent.wait",
    "mcp.app.launch",
    "mcp.app.view",
    "computer_state",
    "authorize input",
    { action: "type", text: "human note", box: "test-box", max_edge: 0 },
    { action: "click", x: 20, y: 30, box: "test-box", max_edge: 0 },
    "mcp.app.release",
    "chat.send",
  ]);
  expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
    sessionKey: "agent:worker:test",
    idempotencyKey: expect.any(String),
  });
  expect(controller.mode).toBe("watching");
  controller.close();
});

it("watches without retaining an App and reacquires control after each hand-back", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  expect(request.mock.calls.at(-1)).toEqual([
    "mcp.app.release",
    {
      sessionKey: "agent:worker:test",
      agentId: "worker",
      viewId: "view-1",
    },
  ]);
  await controller.takeOver();
  await controller.handBack();
  request.mockClear();
  await controller.takeOver();
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "chat.abort",
    "agent.wait",
    "mcp.app.launch",
    "mcp.app.view",
    "mcp.app.callTool",
    "mcp.app.callTool",
  ]);
  expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ viewId: "control-view" });
  controller.close();
});

it("waits for the scoped input grant before accepting any clicks or typing", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  let approve!: (value: { authorized: boolean }) => void;
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, params) =>
    params?.authorizeOnly === true
      ? new Promise((resolve) => {
          approve = resolve;
        })
      : original(method, params),
  );
  const takeover = controller.takeOver();
  await vi.waitFor(() => expect(approve).toBeTypeOf("function"));
  expect(controller.mode).toBe("authorizing");
  controller.type("not admitted");
  controller.act({ action: "click", x: 2, y: 3 });
  expect(request.mock.calls.filter(([, p]) => p?.toolName === "computer_act")).toEqual([
    [
      "mcp.app.callTool",
      expect.objectContaining({ authorizeOnly: true, arguments: { box: "test-box" } }),
    ],
  ]);
  approve({ authorized: true });
  await takeover;
  expect(controller.mode).toBe("controlling");
  controller.act({ action: "key", key: "tab" });
  controller.act({ action: "click", x: 20, y: 30 });
  await controller.handBack();
  expect(request.mock.calls.filter(([, p]) => p?.authorizeOnly)).toHaveLength(1);
  expect(
    request.mock.calls.filter(([, p]) => p?.toolName === "computer_act" && !p.authorizeOnly),
  ).toHaveLength(2);
  controller.close();
});

it("keeps denied or expired input authorization in watch-only mode", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, params) =>
    params?.authorizeOnly === true
      ? Promise.reject(new Error("approval expired"))
      : original(method, params),
  );
  await controller.takeOver();
  expect(controller.mode).toBe("watching");
  expect(controller.error).toBe("approval expired");
  expect(request.mock.calls.at(-1)).toEqual([
    "mcp.app.release",
    { sessionKey: "agent:worker:test", agentId: "worker", viewId: "control-view" },
  ]);
  controller.type("not admitted");
  controller.act({ action: "click", x: 1, y: 1 });
  await controller.handBack();
  expect(
    request.mock.calls.some(([, p]) => p?.toolName === "computer_act" && !p.authorizeOnly),
  ).toBe(false);
  expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
  controller.close();
});

it("combines unsent typing behind a slow call without crossing click or key boundaries", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  let finish!: (value: unknown) => void;
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, params) =>
    params?.toolName === "computer_act" &&
    params.arguments !== null &&
    typeof params.arguments === "object" &&
    "action" in params.arguments &&
    params.arguments.action === "click"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(method, params),
  );
  controller.act({ action: "click", x: 1, y: 2 });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  controller.type("one ");
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  controller.type("two");
  controller.act({ action: "key", key: "tab" });
  controller.type("three");
  const returned = controller.handBack();
  finish({ isError: false });
  await returned;
  const sent = request.mock.calls
    .filter(([, p]) => p?.toolName === "computer_act" && !p.authorizeOnly)
    .map(([, p]) => p?.arguments);
  expect(sent).toEqual([
    { action: "click", x: 1, y: 2, box: "test-box", max_edge: 0 },
    { action: "type", text: "one two", box: "test-box", max_edge: 0 },
    { action: "key", key: "tab", box: "test-box", max_edge: 0 },
    { action: "type", text: "three", box: "test-box", max_edge: 0 },
  ]);
  expect(controller.mode).toBe("watching");
  controller.close();
});

it("does not enable input when the view closes during authorization", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  let approve!: (value: { authorized: boolean }) => void;
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, params) =>
    params?.authorizeOnly === true
      ? new Promise((resolve) => {
          approve = resolve;
        })
      : original(method, params),
  );
  const takeover = controller.takeOver();
  await vi.waitFor(() => expect(approve).toBeTypeOf("function"));
  controller.close();
  approve({ authorized: true });
  await takeover;
  expect(controller.mode).not.toBe("controlling");
  expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
});

it("discards merged typing and later clicks when an in-flight action fails", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  controller.act({ action: "key", key: "tab" });
  await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
  controller.type("first ");
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  controller.type("second");
  controller.act({ action: "click", x: 3, y: 4 });
  const returned = controller.handBack();
  reject(new Error("input delivery unknown"));
  await returned;
  const sent = request.mock.calls.filter(
    ([, p]) => p?.toolName === "computer_act" && !p.authorizeOnly,
  );
  expect(sent).toEqual([
    [
      "mcp.app.callTool",
      expect.objectContaining({
        arguments: { action: "key", key: "tab", box: "test-box", max_edge: 0 },
      }),
    ],
  ]);
  expect(controller.mode).toBe("watching");
  expect(controller.error).toBe("input delivery unknown");
  expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
  controller.close();
});

it("does not resume if releasing the native control lease fails", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  request.mockRejectedValueOnce(new Error("release refused"));
  await controller.handBack();
  expect(controller.error).toBe("release refused");
  expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
  controller.close();
});

it("releases a late control grant after the computer view closes", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  let grant!: (value: { viewId: string }) => void;
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, params) =>
    method === "mcp.app.launch"
      ? new Promise((resolve) => {
          grant = resolve;
        })
      : original(method, params),
  );
  const pending = controller.takeOver();
  await vi.waitFor(() => expect(grant).toBeTypeOf("function"));
  controller.close();
  grant({ viewId: "late-grant" });
  await pending;
  expect(request.mock.calls.at(-1)).toEqual([
    "mcp.app.release",
    { sessionKey: "agent:worker:test", agentId: "worker", viewId: "late-grant" },
  ]);
  expect(request.mock.calls.some(([, params]) => params?.toolName === "computer_state")).toBe(
    false,
  );
});

it("refuses input if a fresh control view points at a different Box", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) =>
    method === "mcp.app.view"
      ? { toolResult: { structuredContent: { box_id: "other-box" } } }
      : original(method, params),
  );
  await controller.takeOver();
  expect(controller.error).toContain("computer changed");
  expect(request.mock.calls.some(([, params]) => params?.toolName === "computer_state")).toBe(
    false,
  );
  expect(request.mock.calls.at(-1)?.[0]).toBe("mcp.app.release");
  controller.close();
});

it("does not enable input while cancellation is still pending", async () => {
  const { controller, request } = fixture();
  request.mockImplementation(async (method) =>
    method === "mcp.app.view"
      ? { toolResult: { structuredContent: { box_id: "test-box" } } }
      : method === "chat.abort"
        ? { runIds: ["run-1"] }
        : method === "agent.wait"
          ? { status: "timeout" }
          : {},
  );
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  expect(controller.mode).toBe("watching");
  expect(controller.error).toContain("still stopping");
  controller.close();
});

it("discards buffered input on close and never resumes work automatically", async () => {
  const { controller, request, disconnect } = fixture();
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  controller.type("discard me");
  controller.act({ action: "key", key: "tab" });
  controller.close();
  await controller.handBack();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(
    request.mock.calls.some(([, p]) => p?.toolName === "computer_act" && !p.authorizeOnly),
  ).toBe(false);
  expect(request.mock.calls.some(([m]) => m === "chat.send")).toBe(false);
});

it("does not resume after a failed input action or retry the uncertain action", async () => {
  const { controller, request } = fixture();
  await controller.open(document.createElement("div"));
  await controller.takeOver();
  request.mockRejectedValueOnce(new Error("transport lost"));
  controller.type("note");
  await controller.handBack();
  expect(controller.error).toBe("transport lost");
  expect(request.mock.calls.some(([m]) => m === "chat.send")).toBe(false);
  controller.close();
});

it("keeps view credentials on the official Box socket origin", () => {
  expect(boxSocketUrl("wss://mcp.box.simular.ai/screen")).toBe("wss://mcp.box.simular.ai/screen");
  for (const url of [
    "wss://attacker.example/",
    "ws://mcp.box.simular.ai/",
    "wss://user:secret@mcp.box.simular.ai/",
  ]) {
    expect(() => boxSocketUrl(url)).toThrow();
  }
});
