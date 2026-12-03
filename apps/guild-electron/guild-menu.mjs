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
