/** The native menu is available during onboarding and in the local workspace. */
export function guildMenuItems({
  updateReady = false,
  checkUpdates = false,
  deviceItems = [],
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
    { type: "separator" },
    { role: "hide" },
    { role: "hideOthers" },
    { role: "unhide" },
    { type: "separator" },
    { role: "quit" },
  ];
}
