/** The native menu is available during onboarding and in the local workspace. */
export function guildMenuItems({
  updateReady = false,
  checkUpdates = false,
  deviceItems = [],
  openAtLogin,
  on,
}) {
  return [
    { role: "about" },
    ...(updateReady
      ? [{ label: "Restart to Update", click: on.restartToUpdate }]
      : checkUpdates
        ? [{ label: "Check for Updates…", click: on.checkForUpdates }]
        : []),
    { type: "separator" },
    { label: "Accounts and Models…", click: on.openAccounts },
    { label: "Sign Out…", click: on.openAccounts },
    ...deviceItems,
    // Scheduled tasks only run while Guild is open (issue #28). Undefined hides the item.
    ...(openAtLogin === undefined
      ? []
      : [
          {
            label: "Open Guild at Login",
            type: "checkbox",
            checked: Boolean(openAtLogin),
            click: (item) => on.setOpenAtLogin(Boolean(item?.checked)),
          },
        ]),
    { type: "separator" },
    { role: "hide" },
    { role: "hideOthers" },
    { role: "unhide" },
    { type: "separator" },
    { role: "quit" },
  ];
}

export const ISSUES_URL = "https://github.com/rivetfields-research/guild-oss/issues/new";

/**
 * A new bug report on GitHub with the version filled in. The field ids (`version`, `os`)
 * come from .github/ISSUE_TEMPLATE/bug_report.yml.
 */
export function reportProblemURL({ version, system } = {}) {
  const url = new URL(ISSUES_URL);
  url.searchParams.set("template", "bug_report.yml");
  if (version) url.searchParams.set("version", String(version));
  if (system) url.searchParams.set("os", String(system));
  return url.href;
}

/** The Help menu: Report a Problem opens the bug report in the person's browser. */
export function helpMenuItems({ version, system, on }) {
  return [
    {
      label: "Report a Problem…",
      click: () => on.openExternal(reportProblemURL({ version, system })),
    },
  ];
}
