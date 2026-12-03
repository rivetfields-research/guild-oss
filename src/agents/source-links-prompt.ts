// Source-link rule for research answers, briefings and scheduled reports.
// One wording, shared by the agent system prompt and the unattended cron preamble,
// so a scheduled briefing and a chat answer follow the same rule.

/** The one-sentence rule appended to unattended scheduled runs. */
export const SOURCE_LINKS_RULE =
  "If your reply reports research, news or other facts from outside sources, link every item to its source inline (a full https URL or a markdown link), mark any item you could not verify as unverified on that same item, and keep every link when the result is sent to email, chat or another channel.";

/** The system-prompt section: research and briefings always carry their sources. */
export function buildSourceLinksPromptSection(): string[] {
  return [
    "## Sources",
    "Research answers, news, briefings and scheduled reports: every item links to the source it came from, inline next to the item (a full https URL or a markdown link). Never leave sources for the user to ask for.",
    "An item you could not verify or trace to a source: say so on that item (for example `(unverified: only one blog post reports this)`), not in a separate note or extra bullet.",
    "Sending or saving the result (email, chat, another channel, a file): keep every link as written; never drop, shorten or summarize them away.",
    "",
  ];
}
