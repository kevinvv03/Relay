#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { detectLocalAgents } from "../apps/desktop/dist/relayd/agents.js";
import { AGENT_MANIFESTS } from "../apps/desktop/dist/relayd/adapters/manifests.js";

const compatPath = resolve(import.meta.dirname, "../config/agent-compatibility.json");
const compat = JSON.parse(readFileSync(compatPath, "utf8"));
const manifestKinds = Object.keys(AGENT_MANIFESTS);
const matrixAgents = compat.agents ?? {};
const missing = manifestKinds.filter((kind) => !Object.prototype.hasOwnProperty.call(matrixAgents, kind));

if (missing.length > 0) {
  console.error(`Compatibility matrix missing manifests: ${missing.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`Manifest/compatibility check OK (${manifestKinds.length} agent kinds).`);
}

const results = await detectLocalAgents();
for (const item of results) {
  const compatLevel = item.compatibility?.level ?? "unknown";
  const acpTag = item.capabilities?.acp ? "acp" : "native";
  console.log(
    `[${item.status}] ${item.kind} (${compatLevel}, ${acpTag}) — ${item.detail}`,
  );
}
