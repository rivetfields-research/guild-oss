// Repair hints for people using the Guild app, who never run the engine's command line.

/** True inside the Guild desktop app, which starts the engine with GUILD_DESKTOP=1. */
export function isGuildDesktop(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUILD_DESKTOP === "1";
}

/**
 * What a Guild user can do when the engine would tell a command-line user to run
 * `openclaw doctor`. Guild has no repair command of its own, so this says so plainly and points
 * to where the problem gets fixed.
 */
export const GUILD_REPAIR_HINT =
  "Guild couldn't repair this on its own. Quit and reopen Guild; if it keeps happening, report it at https://github.com/rivetfields-research/guild-oss/issues.";

/**
 * What a Guild user can do when the engine would tell a command-line user to run another
 * `openclaw` command (onboard, setup, configure, channels, models, plugins, dashboard). Guild
 * makes those changes in its own Settings.
 */
export const GUILD_SETTINGS_HINT = "Open Settings in Guild to change this.";

// One clause or sentence that tells someone to run an `openclaw` command, with or without
// backticks, options, or a "stop the Gateway and" lead-in. The punctuation that ends it is left
// in place.
const DOCTOR_INSTRUCTION = /(^|[.;!?]\s+|;\s*|\n)([^.;!?\n]*\bopenclaw\s+doctor\b[^.;!?\n]*)/g;
const COMMAND_INSTRUCTION =
  /(^|[.;!?]\s+|;\s*|\n)([^.;!?\n]*\bopenclaw\s+(?:onboard|setup|configure|channels|models|plugins|dashboard|update|gateway|agents|config)\b[^.;!?\n]*)/g;
// The engine's name used as a word ("OpenClaw host links", "OpenClaw's tool restrictions").
// Identifiers such as OpenClawKit or openclaw.json are left alone.
const ENGINE_NAME = /\bOpenClaw\b/g;

function replaceInstructions(text: string, pattern: RegExp, hint: string): string {
  const hintBody = hint.replace(/\.$/u, "");
  let replaced = false;
  return text.replace(
    pattern,
    (match: string, lead: string, _clause: string, offset: number, whole: string) => {
      if (replaced) {
        // One hint per message is enough. Drop the repeat and the separator before it.
        return lead.startsWith("\n") ? "\n" : "";
      }
      replaced = true;
      const separator = lead === "" ? "" : lead.startsWith("\n") ? "\n" : ". ";
      const next = whole.charAt(offset + match.length);
      const closed = next === "." || next === "!" || next === "?";
      return `${separator}${hintBody}${closed ? "" : "."}`;
    },
  );
}

/**
 * Replaces instructions to run `openclaw` commands with Guild's own wording, and the engine's
 * name with Guild's, when running inside the Guild app. Elsewhere the text is returned
 * unchanged, so command-line users keep the command they can run.
 */
export function toGuildUserText(text: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isGuildDesktop(env) || !/openclaw/iu.test(text)) {
    return text;
  }
  let result = text;
  if (/\bopenclaw\s+doctor\b/u.test(result)) {
    result = replaceInstructions(result, DOCTOR_INSTRUCTION, GUILD_REPAIR_HINT);
  }
  if (COMMAND_INSTRUCTION.test(result)) {
    COMMAND_INSTRUCTION.lastIndex = 0;
    result = replaceInstructions(result, COMMAND_INSTRUCTION, GUILD_SETTINGS_HINT);
  }
  return result.replace(ENGINE_NAME, "Guild");
}
