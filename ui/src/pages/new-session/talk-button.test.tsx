/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush } from "../../test-helpers/solid-settle.ts";
import { clearPendingTalkStart, takePendingTalkStart } from "../chat/talk/pending-talk-start.ts";
import { NewSessionTalkButton } from "./talk-button.tsx";

afterEach(() => {
  clearPendingTalkStart();
  document.body.replaceChildren();
});

function mount(disabled: boolean) {
  const onStartSession = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  mountSolid(() => <NewSessionTalkButton disabled={disabled} onStartSession={onStartSession} />, {
    container,
  });
  flush();
  return { container, onStartSession };
}

describe("new-session Talk button", () => {
  it("shows the same Talk control as existing chats and starts the session with Talk", () => {
    const { container, onStartSession } = mount(false);
    const button = container.querySelector<HTMLButtonElement>("[data-new-session-talk]")!;
    expect(button.classList.contains("chat-send-btn--talk-mode")).toBe(true);
    expect(button.getAttribute("aria-label")).toBe("Tap to talk");
    button.click();
    expect(onStartSession).toHaveBeenCalledOnce();
    // The press asks nothing by itself; only the session its start creates gets Talk.
    expect(takePendingTalkStart("agent:main:dashboard:new")).toBe(false);
  });

  it("does nothing while the session cannot start", () => {
    const { container, onStartSession } = mount(true);
    const button = container.querySelector<HTMLButtonElement>("[data-new-session-talk]")!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(onStartSession).not.toHaveBeenCalled();
  });
});
