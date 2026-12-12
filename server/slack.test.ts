// The Slack adapter against a fake Slack (Web API + a Socket Mode WebSocket): connecting the app, linking a user with a
// one-time code, strangers ignored, buttons that carry their card, Disconnect; plus the mrkdwn and the text rules.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './testuntil.ts';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sl-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
// Bot tokens are vault secrets (docs/secrets.md): a vault's token file goes here, never to the server's /srv path.
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';

const BOT = 'xoxb-1111-2222-testtesttesttesttest'; // private-scan: allow fake test token
// Fake test tokens, built from parts so secret scanners do not take them for real ones.
const APP = ['xapp', '1', 'A0TEST', '3333', 'testtesttesttesttesttest'].join('-');
const calls: { method: string; body: Record<string, string> }[] = [];
let sock: WebSocket | null = null;
const api = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const method = (req.url ?? '').replace(/^\//, '');
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    const body = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
    calls.push({ method, body });
    const send = (j: unknown) => res.end(JSON.stringify(j));
    if (method === 'apps.connections.open') return send(token === APP ? { ok: true, url: `ws://127.0.0.1:${port}/socket` } : { ok: false, error: 'invalid_auth' });
    if (token !== BOT) return send({ ok: false, error: 'invalid_auth' });
    if (method === 'auth.test') return send({ ok: true, user: 'taskdesk', user_id: 'UBOT00001', team: 'Test Team', team_id: 'T000TEST', bot_id: 'B0001' });
    if (method === 'bots.info') return send({ ok: true, bot: { app_id: 'A0TEST' } });
    if (method === 'users.info') return send({ ok: true, user: { real_name: 'Ada Lovelace' } });
    if (method === 'conversations.open') return send({ ok: true, channel: { id: 'D0002' } });
    return send({ ok: true });
  });
});
const wss = new WebSocketServer({ server: api });
wss.on('connection', (ws) => {
  sock = ws;
  ws.send(JSON.stringify({ type: 'hello' }));
});
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
const port = (api.address() as { port: number }).port;
process.env.TASKDESK_SLACK_API = `http://127.0.0.1:${port}`;

const sl = await import('./slack.ts');

after(() => {
  sl.slackUnlink(null);
  wss.close();
  api.close();
});

let n = 0;
const dm = (user: string, text: string) => sock!.send(JSON.stringify({ type: 'events_api', envelope_id: `e${++n}`, payload: { event: { type: 'message', channel: 'D0001', channel_type: 'im', user, text, ts: `1.${n}` } } }));
const posted = () => calls.filter((c) => c.method === 'chat.postMessage');

test('wrong tokens are refused in plain words before anything is saved', async () => {
  await assert.rejects(sl.setTokens(null, 'xoxp-123', APP), /xoxb-/);
  await assert.rejects(sl.setTokens(null, 'xoxb-1111-2222-wrongwrongwrongwrong', APP), /refused the bot token/); // private-scan: allow fake test token
  await assert.rejects(sl.setTokens(null, BOT, ['xapp', '1', 'A0TEST', '3333', 'wrongwrongwrongwrong'].join('-')), /app-level token/);
  assert.equal(sl.slackStatus(null).bot, null);
});

test('connect, link with a code, then only the linked user is let in', async () => {
  const st = await sl.setTokens(null, BOT, APP);
  assert.equal(st.state, 'connected');
  assert.equal(st.bot, 'taskdesk');
  assert.equal(st.team, 'Test Team');
  assert.equal(st.linked, false, 'an app nobody may write to is not linked yet');
  assert.equal(sl.slackChannel.live(null), false, 'not live without a linked user');

  // A stranger, and a stranger with a wrong code: ignored, nothing sent.
  dm('UZED00001', 'hello');
  dm('UZED00001', 'TD-00000000');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sl.slackStatus(null).allow, []);
  assert.equal(posted().length, 0);

  const link = sl.slackLink(null);
  assert.match(link.code!, /^TD-[0-9A-F]{8}$/);
  assert.equal(link.link, 'https://slack.com/app_redirect?app=A0TEST&team=T000TEST');
  dm('UADA00001', link.code!);
  await until('slack user allowed', () => sl.slackStatus(null).allow.length === 1, 3000);
  await until('linked reply posted', () => posted().some((c) => /Linked/.test(c.body.text)), 3000);
  await until('slack user name loaded', () => sl.slackStatus(null).names.UADA00001 === 'Ada Lovelace', 3000);
  assert.equal(sl.slackStatus(null).linked, true);
  assert.equal(sl.slackChannel.live(null), true);

  // The code is used up.
  dm('UZED00002', link.code!);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sl.slackStatus(null).allow, ['UADA00001']);
});

test('buttons carry their card; Slack gets form fields, blocks as JSON', async () => {
  calls.length = 0;
  await sl.slackChannel.send(null, { parts: ['Tea or coffee?'], media: [], choices: [{ label: 'Tea' }, { label: 'Coffee' }], card: 'abc123' } as never);
  const c = posted().at(-1)!;
  assert.equal(c.body.channel, 'D0001');
  const blocks = JSON.parse(c.body.blocks) as { type: string; elements?: { value: string; text: { text: string } }[] }[];
  assert.deepEqual(
    blocks[1].elements!.map((e) => [e.value, e.text.text]),
    [
      ['abc123:1', '1. Tea'],
      ['abc123:2', '2. Coffee'],
    ],
  );
});

test('a slash command from another direct message answers in the direct message with the app', async () => {
  calls.length = 0;
  sock!.send(JSON.stringify({ type: 'slash_commands', envelope_id: 'sc1', payload: { user_id: 'UADA00001', channel_id: 'D0000009', text: 'help' } }));
  await until('new task reply posted', () => posted().some((c) => /new/.test(c.body.text ?? '')), 3000);
  assert.ok(posted().every((c) => c.body.channel === 'D0002'), 'never into the colleague chat');
});

test('the allowlist takes member ids only', () => {
  assert.throws(() => sl.setSlackAllow(null, ['@ada']), /U012AB3CD/);
  assert.deepEqual(sl.setSlackAllow(null, ['uada00001', 'UADA00001']).allow, ['UADA00001']);
});

test('Disconnect forgets the tokens, who may write and open link codes', async () => {
  const { code } = sl.slackLink(null);
  const st = sl.slackUnlink(null);
  assert.equal(st.bot, null);
  assert.deepEqual(st.allow, []);
  assert.throws(() => sl.slackLink(null), /tokens first/);
  // Connected again: the old code links nobody.
  await sl.setTokens(null, BOT, APP);
  await until('slack socket open', () => !!sock && sock.readyState === 1, 3000);
  dm('UZED00001', code!);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sl.slackStatus(null).allow, []);
  sl.slackUnlink(null);
});

test('mrkdwn out, plain text in', () => {
  assert.equal(sl.toSlack('**bold**, *it*, ~~gone~~ & `a<b>` [site](https://example.com)'), '*bold*, _it_, ~gone~ &amp; `a&lt;b&gt;` <https://example.com|site>');
  assert.equal(sl.toSlack('```js\nif (a < b) {}\n```'), '```if (a &lt; b) {}```');
  assert.equal(sl.fromSlack('see <https://example.com|the site> &amp; <https://example.org> <@U012AB3CD|ada> &lt;3'), 'see the site (https://example.com) & https://example.org @ada <3');
  assert.equal(sl.reactionName('👍'), '+1');
  assert.equal(sl.reactionName('🦄'), null);
});
