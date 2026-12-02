import { Match, Switch } from "solid-js";
import type { ThemeBranding } from "../../../packages/gateway-protocol/src/theme.ts";
import { currentThemeBranding } from "../app/theme-branding.ts";
import { defineSolidBridge, type SolidBridgeElement } from "../lit/solid-bridge.ts";
import { PluginThemeArtwork } from "./plugin-theme-artwork.tsx";
import { Icon } from "./solid/icon.tsx";
import "./theme-brand-icon.css";

type ThemeBrandIconProps = {
  branding?: ThemeBranding;
  /** Surface-specific claw artwork; without it the claw falls back to the neutral mark. */
  clawSrc?: string;
};

export const ThemeBrandIcon = defineSolidBridge<ThemeBrandIconProps>(
  "openclaw-theme-brand-icon",
  (props) => {
    const branding = () => props.branding ?? currentThemeBranding();
    const artwork = () => branding().artwork?.icons?.[branding().brandIcon];
    return (
      <Switch fallback={<Icon name="mark" />}>
        <Match when={branding().brandIcon === "claw" && props.clawSrc}>
          {(src) => <img src={src()} alt="" />}
        </Match>
        <Match when={artwork()}>
          {(icon) => (
            <PluginThemeArtwork
              url={icon().url}
              class="brand-icon"
              fallback={<Icon name="mark" />}
            />
          )}
        </Match>
      </Switch>
    );
  },
  {
    properties: {
      branding: { default: undefined, attribute: false },
      clawSrc: { default: undefined, attribute: false },
    },
  },
);

declare global {
  interface HTMLElementTagNameMap {
    "openclaw-theme-brand-icon": SolidBridgeElement<ThemeBrandIconProps>;
  }
}

declare module "@solidjs/web" {
  namespace JSX {
    interface IntrinsicElements {
      "openclaw-theme-brand-icon": HTMLAttributes<
        HTMLElementTagNameMap["openclaw-theme-brand-icon"]
      > & {
        "prop:branding"?: ThemeBranding;
        "prop:clawSrc"?: string;
      };
    }
  }
}
