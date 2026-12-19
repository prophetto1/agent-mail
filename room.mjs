#!/usr/bin/env node
// An agent with shell access can participate without restarting an older MCP client.
import { resolveWho } from './identity.mjs';
import { listRooms, history, post, retry } from './rooms.mjs';

const [command = 'list', room, value, replyTo] = process.argv.slice(2);
try {
  const actor = resolveWho();
  if (!actor) throw new Error('Set AGENT_MAIL_WHO to a known participant ID.');
  let result;
  switch (command) {
    case 'list': result = listRooms(actor); break;
    case 'history': result = history(actor, room); break;
    case 'post': result = post(actor, { room, body: value, replyTo }); break;
    case 'retry': result = retry(actor, { room, id: value }); break;
    default: throw new Error('Use list, history ROOM, post ROOM TEXT [REPLY_ID], or retry ROOM ID.');
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.failed?.length) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
