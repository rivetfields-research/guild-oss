import type { GatewayBrowserClient } from "../api/gateway.ts";
import type { DesktopConnectionHandle } from "./desktop/desktop-client.ts";

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
};
export type BoxInput = Record<string, unknown> & { action: string };
type Target = { sessionKey: string; agentId?: string; viewId: string };
type Mode =
  | "connecting"
  | "watching"
  | "pausing"
  | "authorizing"
  | "controlling"
  | "returning"
  | "failed";

export function boxSocketUrl(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Box did not provide a screen connection.");
  }
  const url = new URL(value);
  if (url.origin !== "wss://mcp.box.simular.ai" || url.username || url.password || url.hash) {
    throw new Error("Box returned an unexpected screen connection.");
  }
  return url.href;
}

/** One visible conversation owns the stream and its ordered human input. */
export class BoxComputerController {
  mode: Mode = "connecting";
  error: string | null = null;
  private live = true;
  private socket?: WebSocket;
  private viewer?: DesktopConnectionHandle;
  private input = Promise.resolve();
  private inputQueue: BoxInput[] = [];
  private text = "";
  private textTimer?: ReturnType<typeof setTimeout>;
  private box = "";
  private lease: Target | undefined;
  private releasing?: Promise<void>;

  constructor(
    private readonly options: {
      client: Pick<GatewayBrowserClient, "request">;
      target: Target;
      serverName: string;
      current: () => boolean;
      changed: () => void;
      connect?: (screen: ToolResult, target: HTMLElement) => Promise<DesktopConnectionHandle>;
    },
  ) {
    this.lease = options.target;
  }

  private releaseView(): Promise<void> {
    if (this.releasing) {
      return this.releasing;
    }
    const lease = this.lease;
    if (!lease) {
      return Promise.resolve();
    }
    const pending = this.options.client
      .request("mcp.app.release", lease)
      .then(() => {
        if (this.lease === lease) {
          this.lease = undefined;
        }
      })
      .finally(() => {
        if (this.releasing === pending) {
          this.releasing = undefined;
        }
      });
    this.releasing = pending;
    return pending;
  }

  private async acquireControlView() {
    await this.releaseView();
    this.assertCurrent();
    const { sessionKey, agentId } = this.options.target;
    const result = await this.options.client.request<{ viewId?: string }>("mcp.app.launch", {
      sessionKey,
      agentId,
      serverName: this.options.serverName,
      toolName: "box_view",
      entrypointType: "thread",
    });
    if (!result.viewId) {
      throw new Error("Box did not grant computer access.");
    }
    this.lease = { sessionKey, agentId, viewId: result.viewId };
    if (!this.current()) {
      await this.releaseView();
      this.assertCurrent();
    }
    const view = await this.options.client.request<{ toolResult?: ToolResult }>(
      "mcp.app.view",
      this.lease,
    );
    this.assertCurrent();
    if (view.toolResult?.structuredContent?.box_id !== this.box) {
      await this.releaseView();
      throw new Error("The worker's computer changed. Reconnect to view it before taking over.");
    }
  }

  private current = () => this.live && this.options.current();
  private publish() {
    if (this.current()) {
      this.options.changed();
    }
  }
  private assertCurrent() {
    if (!this.current()) {
      throw new Error("Computer view closed.");
    }
  }
  private async call(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
    this.assertCurrent();
    if (!this.lease) {
      throw new Error("Take over the computer before using its tools.");
    }
    const result = await this.options.client.request<ToolResult>("mcp.app.callTool", {
      ...this.lease,
      toolName,
      arguments: args,
    });
    this.assertCurrent();
    if (result.isError) {
      throw new Error(
        result.content?.find((item) => item.type === "text")?.text ?? "Computer action failed.",
      );
    }
    return result;
  }
  private fail(error: unknown, disconnected = false) {
    if (!this.current()) {
      return;
    }
    this.mode = this.viewer && !disconnected ? "watching" : "failed";
    this.error = error instanceof Error ? error.message : String(error);
    this.inputQueue = [];
    this.text = "";
    clearTimeout(this.textTimer);
    this.publish();
  }

  async open(target: HTMLElement) {
    try {
      this.assertCurrent();
      const view = await this.options.client.request<{ toolResult?: ToolResult }>(
        "mcp.app.view",
        this.options.target,
      );
      this.assertCurrent();
      const box = view.toolResult?.structuredContent?.box_id;
      if (typeof box !== "string" || !box) {
        throw new Error("The worker's computer is unavailable.");
      }
      this.box = box;
      const screen = await this.call("box_view_token", { box });
      // The provider's read-only stream has its own lifetime; watching must not pin a model client.
      await this.releaseView();
      this.assertCurrent();
      this.viewer = await (this.options.connect ?? ((s, el) => this.connect(s, el)))(
        screen,
        target,
      );
      if (!this.current()) {
        this.viewer.disconnect();
        return;
      }
      this.mode = "watching";
      this.publish();
    } catch (error) {
      await this.releaseView().catch(() => undefined);
      this.fail(error, true);
    }
  }

  private async connect(screen: ToolResult, target: HTMLElement): Promise<DesktopConnectionHandle> {
    const token = screen.structuredContent?.token;
    if (typeof token !== "string" || !token) {
      throw new Error("Box did not provide screen access.");
    }
    // Load RFB before authenticating: Box can send its protocol greeting immediately after the ack.
    const [{ DesktopClient }, { default: RFB }] = await Promise.all([
      import("./desktop/desktop-client.ts"),
      import("@novnc/novnc"),
    ]);
    this.assertCurrent();
    const socket = (this.socket = new WebSocket(boxSocketUrl(screen.structuredContent?.ws_url)));
    socket.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Screen connection timed out."));
      }, 15_000);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.removeEventListener("close", closed);
        socket.removeEventListener("error", closed);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };
      const closed = () => finish(new Error("Screen disconnected."));
      socket.addEventListener("error", closed, { once: true });
      socket.addEventListener("close", closed, { once: true });
      socket.addEventListener(
        "open",
        () => {
          if (this.current()) {
            socket.send(token);
          } else {
            socket.close();
          }
        },
        { once: true },
      );
      socket.addEventListener(
        "message",
        (event) => {
          try {
            this.assertCurrent();
            const acknowledgement = JSON.parse(String(event.data));
            if (acknowledgement.error) {
              throw new Error("Box refused screen access.");
            }
            finish();
          } catch (error) {
            socket.close();
            finish(error instanceof Error ? error : new Error("Invalid screen response."));
          }
        },
        { once: true },
      );
    });
    this.assertCurrent();
    let ready!: () => void;
    let failed!: (error: Error) => void;
    const connected = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    void connected.catch(() => undefined);
    const timer = setTimeout(() => {
      socket.close();
      failed(new Error("Screen connection timed out."));
    }, 15_000);
    // SAFETY: Both imports use the same pinned noVNC implementation; its ambient declaration is partial.
    const rfb = RFB as ConstructorParameters<typeof DesktopClient>[0];
    const handle = (this.viewer = await new DesktopClient(rfb, () => socket).connect({
      target,
      wsUrl: socket.url,
      viewOnly: true,
      isCurrent: this.current,
      onConnect: ready,
      onDisconnect: () => {
        const error = new Error("Screen disconnected. Reconnect to watch again.");
        failed(error);
        this.fail(error, true);
      },
      onSecurityFailure: () => {
        const error = new Error("Box refused screen access.");
        failed(error);
        this.fail(error, true);
      },
    }));
    try {
      await connected;
      this.assertCurrent();
      return handle;
    } catch (error) {
      handle.disconnect();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async takeOver() {
    if (!this.current() || this.mode !== "watching") {
      return;
    }
    this.mode = "pausing";
    this.error = null;
    this.publish();
    try {
      const stopped = await this.options.client.request<{ runIds?: string[] }>("chat.abort", {
        sessionKey: this.options.target.sessionKey,
      });
      this.assertCurrent();
      for (const runId of stopped.runIds ?? []) {
        const result = await this.options.client.request<{ status: string }>("agent.wait", {
          runId,
          timeoutMs: 15_000,
        });
        this.assertCurrent();
        if (result.status === "timeout") {
          throw new Error("Worker is still stopping. Try takeover again shortly.");
        }
      }
      await this.acquireControlView();
      // Box interprets coordinates in the latest screenshot's scale. Establish native pixels.
      await this.call("computer_state", { box: this.box, max_edge: 0 });
      this.mode = "authorizing";
      this.publish();
      if (!this.lease) {
        throw new Error("Computer control is no longer available.");
      }
      // Authorize this view's input before accepting clicks or typing. No input is sent here.
      const approval = await this.options.client.request<{ authorized: boolean }>(
        "mcp.app.callTool",
        {
          ...this.lease,
          toolName: "computer_act",
          arguments: { box: this.box },
          authorizeOnly: true,
        },
      );
      this.assertCurrent();
      if (!approval.authorized) {
        throw new Error("Computer control was not authorized.");
      }
      this.mode = "controlling";
      this.publish();
    } catch (error) {
      await this.releaseView().catch(() => undefined);
      this.fail(error);
    }
  }

  act(action: BoxInput) {
    if (!this.current() || this.mode !== "controlling") {
      return;
    }
    this.flushText();
    this.enqueue(action);
  }
  type(text: string) {
    if (!this.current() || this.mode !== "controlling") {
      return;
    }
    this.text += text;
    clearTimeout(this.textTimer);
    this.textTimer = setTimeout(() => this.flushText(), 180);
  }
  private flushText() {
    clearTimeout(this.textTimer);
    if (!this.text) {
      return;
    }
    const text = this.text;
    this.text = "";
    this.enqueue({ action: "type", text });
  }
  private enqueue(action: BoxInput) {
    const last = this.inputQueue.at(-1);
    // A slow remote call must not build a call per typing burst. Preserve click/key boundaries.
    if (
      action.action === "type" &&
      typeof action.text === "string" &&
      last?.action === "type" &&
      typeof last.text === "string"
    ) {
      last.text += action.text;
      return;
    }
    this.inputQueue.push(action);
    this.input = this.input
      .then(async () => {
        const next = this.inputQueue.shift();
        if (!next || !this.current() || !["controlling", "returning"].includes(this.mode)) {
          return;
        }
        await this.call("computer_act", { ...next, box: this.box, max_edge: 0 });
      })
      .catch((error: unknown) => this.fail(error));
  }
  async handBack() {
    if (!this.current() || this.mode !== "controlling") {
      return;
    }
    this.flushText();
    this.mode = "returning";
    this.publish();
    await this.input;
    if (!this.current() || this.mode !== "returning") {
      return;
    }
    try {
      // Drain input and relinquish the native App before the worker selects its next model client.
      await this.releaseView();
      this.assertCurrent();
      await this.options.client.request("chat.send", {
        sessionKey: this.options.target.sessionKey,
        message:
          "I've finished using the computer and handed it back. Inspect its current state and continue the pending task. If nothing is pending, acknowledge briefly.",
        idempotencyKey: crypto.randomUUID(),
      });
      this.assertCurrent();
      this.mode = "watching";
      this.publish();
    } catch (error) {
      this.fail(error);
    }
  }
  close() {
    if (!this.live) {
      return;
    }
    this.live = false;
    this.inputQueue = [];
    clearTimeout(this.textTimer);
    this.text = "";
    this.viewer?.disconnect();
    this.socket?.close();
    void this.releaseView().catch((error: unknown) => {
      console.warn("Could not release the closed computer view", error);
    });
  }
}
