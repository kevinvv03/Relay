#!/usr/bin/env node
import { detectLocalAgents } from "../apps/desktop/dist/relayd/agents.js";

const results = await detectLocalAgents();
for (const item of results) {
  const compat = item.compatibility?.level ?? "unknown";
  console.log(
    `[${item.status}] ${item.kind} (${compat}) — ${item.detail}`,
  );
}
