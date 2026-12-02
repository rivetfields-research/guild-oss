import { renderAgentAvatarFace } from "../../components/agent-avatar-face.ts";
import { t } from "../../lib/reactive/i18n.ts";
import { LitContent } from "../../lit/solid-bridge.ts";
import "../../styles/agents-home.css";

const copy = (key: string) => t(`custodian.prototype.${key}`);

export function GuildPrototypeAvatar(props: { kind: "chief" | "worker" }) {
  return (
    <span class="guild-prototype__avatar" aria-hidden="true">
      <LitContent
        render={() =>
          renderAgentAvatarFace(
            props.kind === "chief" ? "preview-chief-of-staff" : "preview-reimbursement-worker",
          )
        }
      />
    </span>
  );
}

export function GuildPrototypeScope() {
  return (
    <div class="guild-prototype__scope">
      <div>
        <h3>{copy("canPrepare")}</h3>
        <p>{copy("canPrepareBody")}</p>
      </div>
      <div>
        <h3>{copy("youDecide")}</h3>
        <p>{copy("youDecideBody")}</p>
      </div>
      <div>
        <h3>{copy("outOfScope")}</h3>
        <p>{copy("outOfScopeBody")}</p>
      </div>
    </div>
  );
}

export function GuildPrototypePause(props: { paused: boolean; onToggle: () => void }) {
  return (
    <div class="guild-prototype__connection">
      <div class="guild-prototype__connection-copy">
        <h3>{copy("pauseTitle")}</h3>
        <p>{props.paused ? copy("pausePreviewOn") : copy("pausePreviewOff")}</p>
      </div>
      <button
        class="btn"
        type="button"
        aria-pressed={props.paused ? "true" : "false"}
        onClick={() => props.onToggle()}
      >
        {props.paused ? copy("resumePreview") : copy("pausePreview")}
      </button>
    </div>
  );
}

export function GuildPrototypeTeam(props: {
  name: string;
  job: string;
  paused: boolean;
  onChief: () => void;
  onWorker: () => void;
}) {
  return (
    <div class="guild-prototype__team-view">
      <p class="guild-prototype__eyebrow">{copy("team.label")}</p>
      <h2>{copy("team.title")}</h2>
      <p class="guild-prototype__lead">{copy("team.body")}</p>
      <div class="agents-home__grid">
        <button
          class="agents-home__card guild-prototype__team-card"
          type="button"
          onClick={() => props.onChief()}
        >
          <div class="agents-home__identity">
            <div class="agents-home__avatar guild-prototype__team-avatar" aria-hidden="true">
              <GuildPrototypeAvatar kind="chief" />
            </div>
            <div class="agents-home__name">
              <h3>{copy("title")}</h3>
              <p>{copy("team.chiefRole")}</p>
            </div>
          </div>
          <p class="guild-prototype__muted">{copy("team.chiefBody")}</p>
          <span class="guild-prototype__badge">{copy("team.guideStatus")}</span>
          <span class="agents-home__open guild-prototype__team-open">
            {copy("team.openConversation")} <span aria-hidden="true">→</span>
          </span>
        </button>
        <button
          class="agents-home__card guild-prototype__team-card guild-prototype__team-worker"
          type="button"
          onClick={() => props.onWorker()}
        >
          <div class="agents-home__identity">
            <div class="agents-home__avatar guild-prototype__team-avatar" aria-hidden="true">
              <GuildPrototypeAvatar kind="worker" />
            </div>
            <div class="agents-home__name">
              <h3>{props.name}</h3>
              <p>{copy("team.workerRole")}</p>
            </div>
          </div>
          <p class="guild-prototype__muted">{props.job || copy("defaultJob")}</p>
          <span class="guild-prototype__badge">
            {props.paused ? copy("team.pausedStatus") : copy("draftStatus")}
          </span>
          <span class="agents-home__open guild-prototype__team-open">
            {copy("team.openWorker")} <span aria-hidden="true">→</span>
          </span>
        </button>
      </div>
      <p class="guild-prototype__footer">{copy("team.previewRoster")}</p>
    </div>
  );
}

export function GuildPrototypeWorkerDetails(props: {
  name: string;
  job: string;
  paused: boolean;
  onBack: () => void;
  onContinue: () => void;
  onTogglePause: () => void;
}) {
  return (
    <div class="guild-prototype__worker-detail">
      <button
        class="btn btn--ghost btn--sm guild-prototype__back-to-team"
        type="button"
        aria-label={copy("team.back")}
        onClick={() => props.onBack()}
      >
        <span aria-hidden="true">←</span> {copy("team.back")}
      </button>
      <div class="guild-prototype__worker-heading">
        <div class="agents-home__avatar guild-prototype__team-avatar" aria-hidden="true">
          <GuildPrototypeAvatar kind="worker" />
        </div>
        <div>
          <p class="guild-prototype__eyebrow">{copy("team.workerDetails")}</p>
          <h2>{props.name}</h2>
        </div>
      </div>
      <div class="guild-prototype__worker-layout">
        <div class="guild-prototype__form">
          <div class="guild-prototype__summary">
            <h3>{copy("responsibility")}</h3>
            <p>{props.job || copy("defaultJob")}</p>
          </div>
          <GuildPrototypeScope />
        </div>
        <div class="guild-prototype__form">
          <div class="guild-prototype__summary">
            <h3>{copy("team.status")}</h3>
            <span class="guild-prototype__status">{copy("draftStatus")}</span>
            <p>{copy("team.notRunning")}</p>
            <div>
              <h3>{copy("lastOutcome")}</h3>
              <p>{copy("noRuns")}</p>
            </div>
            <div>
              <h3>{copy("steps.connections")}</h3>
              <p>{copy("unconnected")}</p>
            </div>
          </div>
          <GuildPrototypePause paused={props.paused} onToggle={() => props.onTogglePause()} />
        </div>
      </div>
      <div class="guild-prototype__actions">
        <button class="btn primary" type="button" onClick={() => props.onContinue()}>
          {copy("team.continue")} <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}
