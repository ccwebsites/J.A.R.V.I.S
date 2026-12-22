// Unit tests for text the user asks to have on their Telegram: only ever their own chat, and an honest
// answer when it fails. Telegram itself is a stub here; nothing goes over the network.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PYTHON } from '../python.mjs';

const STATE = process.env.JARVIS_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-unit-'));
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const require = createRequire(import.meta.url);
require(path.join(ROOT, 'src/main/util.js')).initPaths(ROOT);
const Telegram = require(path.join(ROOT, 'src/main/telegram.js'));
const C = require(path.join(ROOT, 'src/main/config.js'));
const tools = require(path.join(ROOT, 'src/main/brain/tools.js'));
const { claudeDisallowed, systemPrompt } = require(path.join(ROOT, 'src/main/brain/common.js'));

const realFetch = globalThis.fetch;
let sent, answer;
beforeEach(() => {
  sent = [];
  answer = () => ({ ok: true, result: {} });
  globalThis.fetch = async (url, o) => { sent.push({ method: String(url).split('/').pop(), ...JSON.parse(o.body) }); return { json: async () => answer(sent.length) }; };
});
after(() => { globalThis.fetch = realFetch; });

const bot = (o = {}) => new Telegram({ telegramToken: 'test-token', telegramChatId: 42, ...o }, new EventEmitter());

test('text the user asks for goes to their own chat', async () => {
  const r = await bot().sendToUser(' 1. Milk\n2. Eggs ');
  assert.equal(r.ok, true);
  assert.match(r.text, /^Sent/);
  assert.deepEqual(sent, [{ method: 'sendMessage', chat_id: 42, text: '1. Milk\n2. Eggs' }]);
});

test('with no chat, no token, no text or too much text, nothing is sent and it says so', async () => {
  for (const [t, text] of [[bot({ telegramChatId: 0 }), 'hi'], [bot({ telegramToken: '' }), 'hi'], [bot(), '  '], [bot(), 'x'.repeat(12001)]]) {
    const r = await t.sendToUser(text);
    assert.equal(r.ok, false);
    assert.match(r.text, /^Not sent/);
  }
  assert.equal(sent.length, 0);
});

test('a long list arrives whole, split between lines', async () => {
  const lines = Array.from({ length: 300 }, (_, i) => `${i + 1}. ${'item '.repeat(5).trim()}`);
  const r = await bot().sendToUser(lines.join('\n'));
  assert.equal(r.ok, true);
  assert.ok(sent.length > 1 && sent.every((m) => m.text.length <= 4000 && m.chat_id === 42));
  assert.deepEqual(sent.map((m) => m.text).join('\n').split('\n'), lines);
});

test('failures are reported, never called sent', async () => {
  answer = () => ({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
  assert.deepEqual(await bot().sendToUser('hi'), { ok: false, text: 'Not sent: Telegram refused it (Forbidden: bot was blocked by the user).' });
  answer = () => { throw new Error('network down'); };
  let r = await bot().sendToUser('hi');
  assert.ok(!r.ok && /^Not confirmed/.test(r.text));
  sent = [];
  answer = (n) => (n === 1 ? { ok: true } : { ok: false, description: 'Too Many Requests' });
  r = await bot().sendToUser('x'.repeat(5000));
  assert.ok(!r.ok && /^Only the first 1 of 2 messages arrived\. Not sent/.test(r.text));
});

/** Runs scripts/telegram.py and resolves with its exit code and output. */
const script = (args, input = '') => new Promise((resolve) => {
  const p = spawn(PYTHON, ['-I', path.join(ROOT, 'scripts/telegram.py'), ...args], { env: { ...process.env, JARVIS_STATE_DIR: STATE } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('close', (code) => resolve({ code, out }));
  p.stdin.end(input);
});

test('telegram.py hands the text to the running JARVIS and passes its answer on', { skip: process.platform === 'win32' }, async () => {
  assert.equal((await script([])).code, 2);
  const off = await script(['hi']);
  assert.ok(off.code === 1 && /not running/.test(off.out));
  const got = [];
  let reply = { ok: true, text: 'Sent.' };
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => { buf += d; if (buf.includes('\n')) { got.push(JSON.parse(buf)); c.end(JSON.stringify(reply) + '\n'); } });
  });
  await new Promise((r) => server.listen(path.join(STATE, 'jarvis.sock'), r));
  try {
    assert.deepEqual(await script([], "Don't forget:\n- $HOME `milk`\n"), { code: 0, out: 'Sent.\n' });
    reply = { ok: false, text: 'Not sent: refused.' };
    assert.deepEqual(await script(['hi']), { code: 1, out: 'Not sent: refused.\n' });
    assert.deepEqual(got, [{ op: 'telegram', text: "Don't forget:\n- $HOME `milk`" }, { op: 'telegram', text: 'hi' }]);
  } finally { server.close(); }
});

test('every brain is told how, and a read-only agent may not', async () => {
  assert.match(systemPrompt(C.DEFAULTS), /telegram\.py/);
  assert.match(systemPrompt(C.DEFAULTS, '', { file: 'local.md' }), /telegram\.py/);
  C.saveProfile('friday', { guard: 'readonly' });
  const cfg = C.sanitize({ ...C.load(), assistant: 'friday' });
  assert.match(claudeDisallowed(cfg), /Bash\(\*telegram\.py\*\)/);
  assert.match(await tools.execute('run_script', { script: 'telegram.py', args: ['hi'] }, cfg), /switched off/);
});
