#!/usr/bin/env node
// Links this machine's agents to your Agent Monitor account.
//
//   npm run connect -- <your agent token>
//
// Copy the token from the dashboard: Settings -> Connect agents. It is saved in
// ~/.agent-monitor/config.json, where the Claude Code hook and the Codex runner read it.
const { CONFIG_FILE, saveToken } = require("../hooks/token");

const token = (process.argv[2] || "").trim();
if (!/^am_[0-9a-f]{48}$/.test(token)) {
  console.error("Usage: npm run connect -- <agent token>");
  console.error("Copy your token from the dashboard: Settings -> Connect agents. It starts with am_.");
  process.exit(1);
}

saveToken(token);
console.log(`Token saved to ${CONFIG_FILE}`);
console.log("Claude Code and Codex sessions on this machine will now show on your dashboard.");
