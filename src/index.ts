import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import status from "./herdr-status.ts";
import subagents from "./herdr-subagents.ts";
import services from "./herdr-services.ts";

export default function herdr(pi: ExtensionAPI) {
  if (!/^t[a-zA-Z0-9]+$/.test(process.env.HC_TERMINAL_ID ?? "")) return;
  status(pi);
  subagents(pi);
  const enabled = process.env.PI_HERDR_SERVICES;
  if (enabled === "1" || (enabled === undefined && existsSync(join(homedir(), ".config/pi-herdr/services")))) {
    services(pi);
  }
}
