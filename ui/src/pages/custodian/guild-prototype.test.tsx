/* @vitest-environment jsdom */

import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { GuildPrototype } from "./guild-prototype.tsx";

describe("Chief of Staff visual prototype", () => {
  it("walks through the job without claiming creation, access, or completed work", () => {
    const onExit = vi.fn();
    const { container } = mountSolid(() => <GuildPrototype onExit={onExit} />);
    flush();
    const click = (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find((node) =>
        (node.getAttribute("aria-label") ?? node.textContent)?.trim().startsWith(label),
      );
      expect(button, label).toBeDefined();
      button!.click();
      flush();
    };
    expect(container.textContent).toContain(
      "no workers created, accounts connected, or actions taken",
    );
    click("I need someone to handle reimbursements");
    const job = container.querySelector("textarea")!;
    job.value = "Prepare a reimbursement review and wait for my decision.";
    job.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const source = container.querySelector("select")!;
    source.value = "email";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    click("Preview worker");
    expect(container.textContent).toContain("Draft · not created");
    expect(container.textContent).toContain(job.value);
    click("Create worker · preview");
    expect(container.textContent).toContain("Email inbox");
    expect(container.textContent).toContain("selected reimbursement requests");
    expect(container.textContent).not.toContain("Read the request sheet");
    click("Preview access request");
    expect(container.textContent).toContain("Account: not selected");
    expect(container.textContent).toContain("No access request has been sent");
    expect(container.querySelectorAll(".guild-prototype__pill")[0]?.textContent).toBe(
      "Not connected",
    );
    click("Preview supervised review");
    expect(container.textContent).toContain("No requests loaded");
    expect(container.textContent).toContain("no reimbursement records or completed work");
    expect(container.querySelector("table")).toBeNull();
    click("See oversight");
    expect(container.textContent).toContain("Not scheduled");
    click("Preview pause");
    expect(container.textContent).toContain("No real worker was changed");
    click("Back to Chief of Staff");
    click("Review the worker brief");
    expect(container.textContent).toContain(job.value);
    click("Original assistant");
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("lets reviewers jump between stages without filling a setup form", () => {
    const { container } = mountSolid(() => <GuildPrototype onExit={() => undefined} />);
    flush();
    const stages = container.querySelectorAll<HTMLButtonElement>(".guild-prototype__step");
    stages[4]!.click();
    flush();
    expect(stages[4]!.getAttribute("aria-current")).toBe("step");
    expect(container.textContent).toContain("Your first review will appear here");
    stages[1]!.click();
    flush();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("");
    const next = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Preview worker"),
    );
    expect(next?.disabled).toBe(true);
  });

  it("adapts the guidance to the request source and reviewer, and preserves an adjusted job", () => {
    const { container } = mountSolid(() => <GuildPrototype onExit={() => undefined} />);
    flush();
    const click = (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find((node) =>
        (node.getAttribute("aria-label") ?? node.textContent)?.trim().startsWith(label),
      );
      expect(button, label).toBeDefined();
      button!.click();
      flush();
    };
    click("I need someone to handle reimbursements");
    const job = container.querySelector("textarea")!;
    job.value = "Prepare a review of travel expenses.";
    job.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const source = container.querySelector("select")!;
    source.value = "sheet";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    expect(container.querySelector(".guild-prototype__lead")?.textContent).toContain(
      "read access to just that sheet",
    );
    source.value = "email";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    expect(container.querySelector(".guild-prototype__lead")?.textContent).toContain(
      "a specific inbox",
    );
    const reviewer = container.querySelectorAll("input")[1]!;
    reviewer.value = "Sam";
    reviewer.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    expect(container.querySelector(".guild-prototype__lead")?.textContent).toContain(
      "stop for Sam’s review",
    );
    click("Conversation");
    expect(container.textContent).toContain("Welcome back.");
    click("Adjust the job");
    expect(container.querySelector("textarea")?.value).toBe("Prepare a review of travel expenses.");
    expect(container.querySelector("select")?.value).toBe("email");
  });

  it("opens Team and worker details while retaining the conversation draft and preview pause", () => {
    const { container } = mountSolid(() => <GuildPrototype onExit={() => undefined} />);
    flush();
    const click = (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find((node) =>
        (node.getAttribute("aria-label") ?? node.textContent)?.trim().startsWith(label),
      );
      expect(button, label).toBeDefined();
      button!.click();
      flush();
    };
    click("I need someone to handle reimbursements");
    click("Preview worker");
    const name = container.querySelector("input")!;
    name.value = "Expense review draft";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    click("Team");
    expect(container.querySelectorAll(".agents-home__card")).toHaveLength(2);
    expect(container.textContent).toContain("Your real agents and their data are unchanged");
    expect(container.textContent).toContain("Expense review draft");
    container.querySelector<HTMLButtonElement>(".guild-prototype__team-worker")!.click();
    flush();
    expect(container.querySelector(".guild-prototype__worker-detail")).not.toBeNull();
    expect(container.textContent).toContain("Draft · not created");
    expect(container.textContent).toContain("then wait for your decision");
    expect(container.textContent).toContain("No runs recorded");
    click("Preview pause");
    expect(container.textContent).toContain("No real worker was changed");
    click("Back to team");
    expect(container.textContent).toContain("Paused in preview · not created");
    click("Conversation");
    click("Review the worker brief");
    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("Expense review draft");
  });
});
