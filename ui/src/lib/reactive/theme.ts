import type { ApplicationTheme } from "../../app/context-types.ts";
import { currentThemeBranding, subscribeThemeBranding } from "../../app/theme-branding.ts";
import { projectOwner, projectSource } from "./projection.ts";

/** Published theme branding for components outside the application context. */
export function projectThemeBranding() {
  return projectSource(currentThemeBranding, {
    read: (read) => read(),
    subscribe: (_read, notify) => subscribeThemeBranding(notify),
    equality: Object.is,
  });
}

/** Preferences publish immediately; palette facts publish only after application. */
export function projectTheme(theme: ApplicationTheme) {
  const preferences = projectOwner(theme, (source) => source.settings, Object.is);
  const appliedPalette = projectOwner(theme, (source) => source.appliedPalette, Object.is);
  return {
    preferences,
    appliedPalette,
    replaceSource(this: void, source: ApplicationTheme) {
      preferences.replaceSource(source);
      appliedPalette.replaceSource(source);
    },
    dispose(this: void) {
      preferences.dispose();
      appliedPalette.dispose();
    },
  };
}
