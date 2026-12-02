import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import { t } from "../../lib/reactive/i18n.ts";
import "../../styles/guild-prototype.css";
import {
  GuildPrototypeAvatar,
  GuildPrototypePause,
  GuildPrototypeScope,
  GuildPrototypeTeam,
  GuildPrototypeWorkerDetails,
} from "./guild-prototype-team.tsx";

const steps = ["chief", "job", "worker", "connections", "review", "oversight"] as const;

export type GuildWorkerBrief = {
  job: string;
  name: string;
  source: string;
  policy: string;
  approver: string;
};

/** Local walkthrough; its explicit handoff passes an unsent brief to the assistant. */
export function GuildPrototype(props: {
  onExit: () => void;
  onWork?: (brief: GuildWorkerBrief) => void;
}) {
  const [view, setView] = createSignal<"walkthrough" | "team" | "worker">("walkthrough");
  const [step, setStep] = createSignal(0);
  const [job, setJob] = createSignal("");
  const [source, setSource] = createSignal("");
  const [policy, setPolicy] = createSignal("");
  const [approver, setApprover] = createSignal("");
  // The editable name starts in the current locale and remains the user's local draft.
  const [name, setName] = createSignal(untrack(() => t("custodian.prototype.workerName")));
  const [updates, setUpdates] = createSignal("slack");
  const [access, setAccess] = createSignal<string | null>(null);
  const [paused, setPaused] = createSignal(false);
  let shell: HTMLElement | undefined;
  let panel: HTMLElement | undefined;
  createEffect(
    () => [step(), view()] as const,
    () => {
      panel?.focus({ preventScroll: true });
      if (shell) {
        shell.scrollTop = 0;
      }
    },
  );
  const copy = (key: string) => t(`custodian.prototype.${key}`);
  const start = () => {
    if (!job().trim()) {
      setJob(copy("jobPrompt"));
    }
    setStep(1);
  };
  const jobGuidance = () => {
    if (!source()) {
      return copy("jobBody");
    }
    if (approver().trim()) {
      return t("custodian.prototype.jobBodyWithReviewer", { reviewer: approver().trim() });
    }
    return source() === "sheet" ? copy("jobBodySheet") : copy("jobBodyEmail");
  };
  const next = () => setStep((current) => (current === 5 ? 0 : current + 1));

  return (
    <section
      ref={(element) => {
        shell = element;
      }}
      class="guild-prototype"
      aria-label={copy("title")}
    >
      <header class="guild-prototype__header">
        <div class="guild-prototype__brand">
          <GuildPrototypeAvatar kind="chief" />
          <div class="guild-prototype__brand-copy">
            <h1>{copy("title")}</h1>
            <span>{copy("subtitle")}</span>
          </div>
          <span class="guild-prototype__badge">{copy("prototype")}</span>
        </div>
        <nav class="guild-prototype__view-switch" aria-label={copy("team.views")}>
          <button
            type="button"
            aria-pressed={view() === "walkthrough" ? "true" : "false"}
            onClick={() => {
              setStep(0);
              setView("walkthrough");
            }}
          >
            {copy("team.conversation")}
          </button>
          <button
            type="button"
            aria-pressed={view() !== "walkthrough" ? "true" : "false"}
            onClick={() => setView("team")}
          >
            {copy("team.label")}
          </button>
        </nav>
        <Show when={props.onWork}>
          <button
            class="btn primary btn--sm"
            type="button"
            onClick={() =>
              props.onWork?.({
                job: job(),
                name: name(),
                source: source(),
                policy: policy(),
                approver: approver(),
              })
            }
          >
            {t("custodian.chief.open")}
          </button>
        </Show>
        <button class="btn btn--ghost btn--sm" type="button" onClick={() => props.onExit()}>
          {copy("original")}
        </button>
      </header>
      <div class="guild-prototype__banner" role="note">
        {copy("disclosure")}
      </div>
      <Show
        when={view() === "walkthrough"}
        fallback={
          <section
            ref={(element) => {
              panel = element;
            }}
            tabindex="-1"
            class="guild-prototype__team"
            aria-label={copy("team.label")}
          >
            <Show
              when={view() === "team"}
              fallback={
                <GuildPrototypeWorkerDetails
                  name={name().trim() || copy("workerName")}
                  job={job()}
                  paused={paused()}
                  onBack={() => setView("team")}
                  onContinue={() => {
                    setStep(3);
                    setView("walkthrough");
                  }}
                  onTogglePause={() => setPaused(!paused())}
                />
              }
            >
              <GuildPrototypeTeam
                name={name().trim() || copy("workerName")}
                job={job()}
                paused={paused()}
                onChief={() => {
                  setStep(0);
                  setView("walkthrough");
                }}
                onWorker={() => setView("worker")}
              />
            </Show>
          </section>
        }
      >
        <div class="guild-prototype__layout">
          <nav class="guild-prototype__steps" aria-label={copy("journey")}>
            <For each={steps}>
              {(key, index) => (
                <button
                  class="guild-prototype__step"
                  type="button"
                  aria-current={step() === index() ? "step" : undefined}
                  onClick={() => setStep(index())}
                >
                  <span class="guild-prototype__step-number">{index() + 1}</span>
                  <span class="guild-prototype__step-copy">{copy(`steps.${key}`)}</span>
                </button>
              )}
            </For>
          </nav>
          <section
            ref={(element) => {
              panel = element;
            }}
            tabindex="-1"
            class="guild-prototype__panel"
            aria-label={copy(`steps.${steps[step()]}`)}
          >
            <p class="guild-prototype__eyebrow">{copy(`steps.${steps[step()]}`)}</p>
            <Show when={step() === 0}>
              <div class="guild-prototype__conversation">
                <div class="guild-prototype__message">
                  <h2>{job() ? copy("returnGreeting") : copy("greeting")}</h2>
                  <p class="guild-prototype__lead">
                    {job()
                      ? t("custodian.prototype.returnQuestion", {
                          name: name().trim() || copy("workerName"),
                        })
                      : copy("question")}
                  </p>
                  <p class="guild-prototype__muted">
                    {job() ? copy("returnIntro") : copy("intro")}
                  </p>
                </div>
                <Show
                  when={job()}
                  fallback={
                    <button
                      class="btn primary guild-prototype__message--user"
                      type="button"
                      onClick={start}
                    >
                      {copy("jobPrompt")} <span aria-hidden="true">→</span>
                    </button>
                  }
                >
                  <button
                    class="btn primary guild-prototype__message--user"
                    type="button"
                    onClick={() => setStep(2)}
                  >
                    {copy("resume")} <span aria-hidden="true">→</span>
                  </button>
                  <button class="btn btn--ghost" type="button" onClick={start}>
                    {copy("adjustJob")}
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={step() === 1}>
              <h2>{copy("jobTitle")}</h2>
              <p class="guild-prototype__lead">{jobGuidance()}</p>
              <div class="guild-prototype__form">
                <label class="guild-prototype__field">
                  <span>{copy("jobLabel")}</span>
                  <textarea
                    rows="3"
                    value={job()}
                    placeholder={copy("jobPrompt")}
                    onInput={(event) => setJob(event.currentTarget.value)}
                  />
                </label>
                <label class="guild-prototype__field">
                  <span>{copy("sourceLabel")}</span>
                  <select
                    value={source()}
                    onChange={(event) => setSource(event.currentTarget.value)}
                  >
                    <option value="">{copy("decideLater")}</option>
                    <option value="sheet">{copy("spreadsheet")}</option>
                    <option value="email">{copy("emailInbox")}</option>
                  </select>
                </label>
                <div class="guild-prototype__two-column">
                  <label class="guild-prototype__field">
                    <span>{copy("policyLabel")}</span>
                    <input
                      value={policy()}
                      placeholder={copy("policyPlaceholder")}
                      onInput={(event) => setPolicy(event.currentTarget.value)}
                    />
                  </label>
                  <label class="guild-prototype__field">
                    <span>{copy("approverLabel")}</span>
                    <input
                      value={approver()}
                      placeholder={copy("approverPlaceholder")}
                      onInput={(event) => setApprover(event.currentTarget.value)}
                    />
                  </label>
                </div>
              </div>
            </Show>
            <Show when={step() === 2}>
              <span class="guild-prototype__status">{copy("draftStatus")}</span>
              <h2>{copy("workerTitle")}</h2>
              <p class="guild-prototype__lead">{copy("workerBody")}</p>
              <div class="guild-prototype__form">
                <label class="guild-prototype__field">
                  <span>{copy("nameLabel")}</span>
                  <input value={name()} onInput={(event) => setName(event.currentTarget.value)} />
                </label>
                <div class="guild-prototype__summary">
                  <h3>{copy("responsibility")}</h3>
                  <p>{job() || copy("defaultJob")}</p>
                </div>
                <GuildPrototypeScope />
              </div>
            </Show>
            <Show when={step() === 3}>
              <h2>{copy("connectionsTitle")}</h2>
              <p class="guild-prototype__lead">{copy("connectionsBody")}</p>
              <div class="guild-prototype__connection-list">
                <For each={["source", "updates"]}>
                  {(key) => (
                    <div class="guild-prototype__connection">
                      <div class="guild-prototype__connection-icon" aria-hidden="true">
                        {key === "source" ? "01" : key === "updates" ? "02" : "03"}
                      </div>
                      <div class="guild-prototype__connection-copy">
                        <h3>
                          {key === "source"
                            ? source() === "email"
                              ? copy("emailInbox")
                              : source() === "sheet"
                                ? copy("connection.source")
                                : copy("sourceUnspecified")
                            : updates() === "slack"
                              ? "Slack"
                              : copy("email")}
                        </h3>
                        <p>
                          {key === "source"
                            ? source() === "email"
                              ? copy("emailSourcePurpose")
                              : source() === "sheet"
                                ? copy("connection.sourcePurpose")
                                : copy("sourceUnsetPurpose")
                            : copy("connection.updatesPurpose")}
                        </p>
                        <button
                          class="btn btn--ghost btn--sm"
                          type="button"
                          aria-expanded={access() === key ? "true" : "false"}
                          onClick={() => setAccess(access() === key ? null : key)}
                        >
                          {copy("accessRequest")}
                        </button>
                      </div>
                      <span class="guild-prototype__pill">{copy("unconnected")}</span>
                    </div>
                  )}
                </For>
              </div>
              <details class="guild-prototype__details">
                <summary>{copy("laterSystems")}</summary>
                <p>{copy("accountingAccess")}</p>
              </details>
              <Show when={access()}>
                <div class="guild-prototype__details" role="status">
                  <h3>{copy("accessTitle")}</h3>
                  <p>{copy("accessAccount")}</p>
                  <p>
                    {t("custodian.prototype.accessRecipient", {
                      name: name().trim() || copy("workerName"),
                    })}
                  </p>
                  <p>
                    {access() === "source"
                      ? copy("sourceAccess")
                      : access() === "updates"
                        ? copy("updatesAccess")
                        : copy("accountingAccess")}
                  </p>
                  <span class="guild-prototype__muted">{copy("accessNotSent")}</span>
                </div>
              </Show>
            </Show>
            <Show when={step() === 4}>
              <h2>{copy("reviewTitle")}</h2>
              <p class="guild-prototype__lead">{copy("reviewBody")}</p>
              <div class="guild-prototype__empty">
                <span class="guild-prototype__badge">{copy("emptyReviewBadge")}</span>
                <h3>{copy("emptyReviewTitle")}</h3>
                <p>{copy("emptyReviewBody")}</p>
              </div>
              <details class="guild-prototype__details">
                <summary>{copy("reviewChecks")}</summary>
                <ul class="guild-prototype__review-checks">
                  <li>{copy("checkSource")}</li>
                  <li>{copy("checkPolicy")}</li>
                  <li>{copy("checkExceptions")}</li>
                  <li>{copy("checkDecision")}</li>
                </ul>
              </details>
              <p class="guild-prototype__notice">{copy("paymentBoundary")}</p>
            </Show>
            <Show when={step() === 5}>
              <span class="guild-prototype__status">{copy("draftStatus")}</span>
              <h2>{name().trim() || copy("workerName")}</h2>
              <p class="guild-prototype__lead">{copy("oversightBody")}</p>
              <div class="guild-prototype__form">
                <div class="guild-prototype__summary">
                  <h3>{copy("routine")}</h3>
                  <p>{copy("notScheduled")}</p>
                  <span class="guild-prototype__muted">{copy("routineBody")}</span>
                </div>
                <div class="guild-prototype__summary">
                  <h3>{copy("lastOutcome")}</h3>
                  <p>{copy("noRuns")}</p>
                </div>
                <label class="guild-prototype__field">
                  <span>{copy("updatesLabel")}</span>
                  <select
                    value={updates()}
                    onChange={(event) => setUpdates(event.currentTarget.value)}
                  >
                    <option value="slack">Slack</option>
                    <option value="email">{copy("email")}</option>
                  </select>
                  <span class="guild-prototype__muted">{copy("updatesUnconnected")}</span>
                </label>
                <GuildPrototypePause paused={paused()} onToggle={() => setPaused(!paused())} />
                <details class="guild-prototype__details">
                  <summary>{copy("inspectBrief")}</summary>
                  <p>{job() || copy("defaultJob")}</p>
                  <p>
                    {copy("policyLabel")}: {policy() || copy("notSpecified")}
                  </p>
                  <p>
                    {copy("approverLabel")}: {approver() || copy("notSpecified")}
                  </p>
                </details>
              </div>
            </Show>
            <Show when={step() > 0}>
              <footer class="guild-prototype__actions">
                <button
                  class="btn btn--ghost"
                  type="button"
                  onClick={() => setStep((current) => current - 1)}
                >
                  {copy("back")}
                </button>
                <button
                  class="btn primary"
                  type="button"
                  disabled={step() === 1 && !job().trim()}
                  onClick={next}
                >
                  {copy(`next.${steps[step()]}`)} <span aria-hidden="true">→</span>
                </button>
              </footer>
            </Show>
            <p class="guild-prototype__footer">{copy("localDraft")}</p>
          </section>
        </div>
      </Show>
    </section>
  );
}
