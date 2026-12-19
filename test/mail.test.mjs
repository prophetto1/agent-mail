import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-mail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['identity.mjs', 'rooms.mjs', 'mcp-server.mjs', 'mail-hook.mjs', 'mail-hook-cc.mjs', 'mail.ps1', 'identities.example.json']) {
    copyFileSync(new URL('../' + file, import.meta.url), join(dir, file.replace('.example', '')));
  }
  const run = (who, file, input) => {
    const r = spawnSync(process.execPath, [file], {
      cwd: dir, input, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, AGENT_MAIL_WHO: who },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  function rpc(who, method, params = {}) {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n';
    const { result, error } = JSON.parse(run(who, 'mcp-server.mjs', input));
    assert.equal(error, undefined);
    return result;
  }
  const call = (who, name, args = {}) => {
    const response = rpc(who, 'tools/call', { name, arguments: args });
    assert.ok(!response.isError, response.content[0].text);
    return response.content[0].text;
  };
  return { dir, rpc, call, run };
}

test('stdio server, aliases, deduplication, preview and explicit read state', t => {
  const { dir, rpc, call, run } = fixture(t);
  assert.equal(rpc('writer', 'initialize').serverInfo.name, 'agent-mail');
  const tools = rpc('writer', 'tools/list').tools.map(tool => tool.name);
  for (const name of ['mail_who', 'mail_inbox', 'mail_read', 'mail_ack', 'mail_send']) {
    assert.ok(tools.includes(name));
  }
  assert.match(call('author', 'mail_who'), /You: writer/);
  call('writer', 'mail_send', {
    to: ['reviewer', '@review', 'cc'], subject: 'Draft', message: 'Inspect text',
    thread: 'outline', refs: ['draft.md'],
  });
  const files = readdirSync(join(dir, 'inbox', 'reviewer'));
  assert.equal(files.length, 1);
  const file = files[0];
  const hook = () => run('reviewer', 'mail-hook.mjs', '{"hook_event_name":"UserPromptSubmit"}');
  assert.match(hook(), /1 unread/);
  assert.match(call('review', 'mail_read', { file, ack: false }), /Inspect text/);
  assert.match(call('reviewer', 'mail_inbox'), /\[new\].*thread outline.*refs draft.md/);
  call('reviewer', 'mail_ack', { file });
  assert.equal(hook(), '');
  assert.match(call('reviewer', 'mail_inbox'), /\[read\]/);
  assert.match(call('cc', 'mail_inbox'), /\[new\]/);
  assert.ok(rpc('writer', 'tools/call', {
    name: 'mail_send', arguments: { to: 'unknown', body: 'No delivery' },
  }).isError);
});

test('PowerShell sends distinct files, resolves aliases and restricts reads to the inbox', t => {
  const shell = 'pwsh';
  const { dir } = fixture(t);
  function run(...args) {
    return spawnSync(shell, ['-NoProfile', '-NonInteractive', '-File', './mail.ps1', ...args],
      { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  }
  const send = () => run('send', '-From', 'author', '-To', 'review', '-Subject', 'Draft', '-Body', 'Read this');
  const first = send();
  if (first.error?.code === 'ENOENT') return t.skip('PowerShell unavailable');
  assert.equal(first.status, 0, first.stderr);
  const second = send();
  assert.equal(second.status, 0, second.stderr);
  const files = readdirSync(join(dir, 'inbox', 'reviewer'));
  assert.equal(files.length, 2);
  assert.match(run('inbox', '-For', 'review').stdout, /from writer/);
  assert.match(run('read', '-For', 'review', '-File', files[0]).stdout, /Read this/);
  assert.notEqual(run('read', '-For', 'review', '-File', '../outside.md').status, 0);
  assert.notEqual(run('inbox', '-For', '../').status, 0);
});
