#!/usr/bin/env node
// Claude Code (cc) launcher for mail-hook.mjs.
// Pin this client when multiple agents share a workspace.
process.env.AGENT_MAIL_WHO = process.env.AGENT_MAIL_WHO || 'cc';
await import('./mail-hook.mjs');
