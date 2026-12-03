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

// One clause or sentence that tells someone to run `openclaw doctor`, with or without backticks,
// options, or a "stop the Gateway and" lead-in. The punctuation that ends it is left in place.
const DOCTOR_INSTRUCTION = /(^|[.;!?]\s+|;\s*|\n)([^.;!?\n]*\bopenclaw\s+doctor\b[^.;!?\n]*)/g;
const HINT_BODY = GUILD_REPAIR_HINT.replace(/\.$/u, "");

/**
 * Replaces instructions to run `openclaw doctor` with Guild's own wording when running inside
 * the Guild app. Elsewhere the text is returned unchanged, so command-line users keep the
 * command they can run.
 */
export function toGuildUserText(text: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isGuildDesktop(env) || !text.includes("openclaw doctor")) {
    return text;
  }
  let replaced = false;
  return text.replace(
    DOCTOR_INSTRUCTION,
    (match: string, lead: string, _clause: string, offset: number, whole: string) => {
      if (replaced) {
        // One hint per message is enough. Drop the repeat and the separator before it.
        return lead.startsWith("\n") ? "\n" : "";
      }
      replaced = true;
      const separator = lead === "" ? "" : lead.startsWith("\n") ? "\n" : ". ";
      const next = whole.charAt(offset + match.length);
      const closed = next === "." || next === "!" || next === "?";
      return `${separator}${HINT_BODY}${closed ? "" : "."}`;
    },
  );
}
