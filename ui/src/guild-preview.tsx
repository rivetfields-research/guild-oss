import { render } from "@solidjs/web";
import "./styles.css";
import { GuildPrototype } from "./pages/custodian/guild-prototype.tsx";

// This standalone preview mounts no application, Gateway, or provider owners.
const root = document.querySelector<HTMLElement>("#guild-preview");
if (root) {
  const original = new URL("/custodian", window.location.origin);
  const port = new URLSearchParams(window.location.search).get("originalPort");
  if (port && /^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535) {
    original.port = port;
  }
  const working = new URL(original);
  working.search = "?chief=1";
  render(
    () => (
      <GuildPrototype
        onExit={() => window.location.assign(original.href)}
        onWork={() => window.location.assign(working.href)}
      />
    ),
    root,
  );
}
