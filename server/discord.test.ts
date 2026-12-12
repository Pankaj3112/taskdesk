// The Discord adapter against a fake Discord (REST API + a Gateway WebSocket): connecting the bot, linking a user with
// a one-time code, strangers and servers ignored, buttons that carry their card, slash commands, Disconnect; plus the
// text rules.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './testuntil.ts';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dc-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
// Bot tokens are vault secrets (docs/secrets.md): a vault's token file goes here, never to the server's /srv path.
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';

// A fake test token, built from parts so secret scanners do not take it for a real one.
const TOKEN = ['MTAwMDAwMDAwMDAwMDAwMDAw', 'GtEsTx', 'testtesttesttesttesttesttesttesttesttest'].join('.');
const BOT_ID = '100000000000000001';
const ADA = '200000000000000001';
const ZED = '300000000000000001';
const DM = '400000000000000001';
const calls: { method: string; route: string; body: unknown }[] = [];
const frames: { op: number; d?: unknown }[] = [];
let sock: WebSocket | null = null;
let seq = 0;
const api = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const route = (req.url ?? '').replace(/^\/api/, '');
    const auth = String(req.headers.authorization ?? '');
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      // multipart or empty
    }
    calls.push({ method: req.method!, route, body });
    const send = (status: number, j?: unknown) => {
      res.statusCode = status;
      res.end(j === undefined ? '' : JSON.stringify(j));
    };
    if (auth !== `Bot ${TOKEN}`) return send(401, { message: '401: Unauthorized', code: 0 });
    if (route === '/users/@me') return send(200, { id: BOT_ID, username: 'taskdesk', bot: true });
    if (route === '/applications/@me') return send(200, { id: '500000000000000001' });
    if (req.method === 'PUT' && /\/commands$/.test(route)) return send(200, []);
    if (/\/callback$/.test(route)) return send(204);
    if (route === '/users/@me/channels') return send(200, { id: DM });
    return send(200, { id: '600000000000000001' });
  });
});
const wss = new WebSocketServer({ server: api });
wss.on('connection', (ws) => {
  sock = ws;
  ws.on('message', (m) => {
    const f = JSON.parse(String(m)) as { op: number; d?: { token?: string } };
    frames.push(f);
    if (f.op === 1) ws.send(JSON.stringify({ op: 11 }));
    if (f.op === 2) {
      if (f.d?.token !== TOKEN) return ws.close(4004);
      ws.send(JSON.stringify({ op: 0, s: ++seq, t: 'READY', d: { session_id: 's1', resume_gateway_url: `ws://127.0.0.1:${port}`, user: { id: BOT_ID, username: 'taskdesk', bot: true } } }));
    }
  });
  ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
});
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
const port = (api.address() as { port: number }).port;
process.env.TASKDESK_DISCORD_API = `http://127.0.0.1:${port}/api`;
process.env.TASKDESK_DISCORD_GATEWAY = `ws://127.0.0.1:${port}`;

const dc = await import('./discord.ts');

after(() => {
  dc.discordUnlink(null);
  wss.close();
  api.close();
});

let n = 0;
const event = (t: string, d: unknown) => sock!.send(JSON.stringify({ op: 0, s: ++seq, t, d }));
const dm = (user: string, content: string, extra: Record<string, unknown> = {}) =>
  event('MESSAGE_CREATE', { id: `7000000000000000${++n}`, channel_id: DM, author: { id: user, username: user === ADA ? 'ada' : 'zed', global_name: user === ADA ? 'Ada Lovelace' : null }, content, type: 0, ...extra });
const posted = () => calls.filter((c) => c.method === 'POST' && c.route === `/channels/${DM}/messages`);

test('wrong tokens are refused in plain words before anything is saved', async () => {
  await assert.rejects(dc.setToken(null, 'not-a-token'), /Bot › Reset Token/);
  await assert.rejects(dc.setToken(null, 'MTAwMDAwMDAwMDAwMDAwMDAw.GtEsTx.wrongwrongwrongwrongwrongwrongwrong'), /refused the token/); // private-scan: allow fake test token
  assert.equal(dc.discordStatus(null).bot, null);
});

test('connect, register commands, link with a code, then only the linked user is let in', async () => {
  const st = await dc.setToken(null, TOKEN);
  assert.equal(st.state, 'connected');
  assert.equal(st.bot, 'taskdesk');
  assert.match(st.invite ?? '', /client_id=500000000000000001&scope=bot\+applications\.commands/);
  const identify = frames.find((f) => f.op === 2) as { d: { intents: number } };
  assert.equal(identify.d.intents, (1 << 12) | (1 << 9) | (1 << 0), 'direct messages, servers and their messages without content');
  const cmds = calls.find((c) => c.method === 'PUT')!.body as { name: string; contexts: number[] }[];
  assert.deepEqual(
    cmds.map((c) => [c.name, c.contexts]),
    [
      ['new', [1]],
      ['stop', [1]],
      ['help', [1]],
    ],
  );
  assert.equal(dc.discordChannel.live(null), false, 'not live without a linked user');

  // A stranger, a wrong code, a server message and another bot: ignored, nothing sent.
  dm(ZED, 'hello');
  dm(ZED, 'TD-00000000');
  const { code } = dc.discordLink(null);
  dm(ADA, code!, { guild_id: '800000000000000001' });
  dm(ADA, code!, { author: { id: '900000000000000001', bot: true } });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(dc.discordStatus(null).allow, []);
  assert.equal(posted().length, 0);

  const link = dc.discordLink(null);
  assert.match(link.code!, /^TD-[0-9A-F]{8}$/);
  assert.equal(link.link, `https://discord.com/users/${BOT_ID}`);
  dm(ADA, link.code!);
  await until('discord user allowed', () => dc.discordStatus(null).allow.length === 1, 3000);
  await until('linked reply posted', () => posted().some((c) => /Linked/.test((c.body as { content: string }).content)), 3000);
  assert.equal(dc.discordStatus(null).names[ADA], 'Ada Lovelace');
  assert.equal(dc.discordChannel.live(null), true);

  // The code is used up.
  dm(ZED, link.code!);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(dc.discordStatus(null).allow, [ADA]);
});

test('buttons carry their card, five to a row; no mentions ever ping', async () => {
  calls.length = 0;
  const choices = Array.from({ length: 7 }, (_, i) => ({ label: `Option ${i + 1}` }));
  await dc.discordChannel.send(null, { parts: ['Pick one'], media: [], choices, card: 'abc123' } as never);
  const body = posted().at(-1)!.body as { content: string; components: { components: { custom_id: string; label: string }[] }[]; allowed_mentions: { parse: string[] } };
  assert.equal(body.content, 'Pick one');
  assert.deepEqual(body.allowed_mentions.parse, []);
  assert.deepEqual(
    body.components.map((r) => r.components.length),
    [5, 2],
  );
  assert.deepEqual(body.components[0].components[0], { type: 2, style: 2, custom_id: 'abc123:1', label: '1. Option 1' });
});

test('a server message to the bot (a mention, or in a small private server) gets one DM pointer; others get nothing', async () => {
  calls.length = 0;
  const G = { guild_id: '800000000000000001', channel_id: '810000000000000001' };
  dm(ZED, '', { ...G, mentions: [{ id: BOT_ID }] });
  dm(ADA, '', G);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls.length, 0, 'nothing for a stranger, nothing for a message in a busy server that is not to the bot');
  dm(ADA, '', { ...G, mentions: [{ id: BOT_ID }] });
  dm(ADA, '', { ...G, mentions: [{ id: BOT_ID }] });
  await until('discord message posted', () => posted().length === 1, 3000);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(calls.find((c) => c.route === '/users/@me/channels')!.body, { recipient_id: ADA });
  assert.equal(posted().length, 1, 'one hint, not one per message');
  assert.match((posted()[0].body as { content: string }).content, /only here, in this direct message/);
});

test('a button press takes the buttons off; strangers and servers get a private no', async () => {
  calls.length = 0;
  event('INTERACTION_CREATE', { id: '110000000000000001', token: 'itok', type: 3, channel_id: DM, user: { id: ADA }, data: { custom_id: 'abc123:2' }, message: { id: '1' } });
  await until('interaction callback', () => calls.some((c) => /\/interactions\/110000000000000001\/itok\/callback$/.test(c.route)), 3000);
  assert.deepEqual(calls.find((c) => /callback$/.test(c.route))!.body, { type: 7, data: { components: [] } });

  calls.length = 0;
  event('INTERACTION_CREATE', { id: '110000000000000002', token: 'itok2', type: 2, channel_id: DM, user: { id: ZED }, data: { name: 'new' } });
  event('INTERACTION_CREATE', { id: '110000000000000003', token: 'itok3', type: 2, guild_id: '800000000000000001', channel_id: '1', member: { user: { id: ADA } }, data: { name: 'new' } });
  await until('second interaction callback', () => calls.filter((c) => /callback$/.test(c.route)).length === 2, 3000);
  assert.deepEqual(calls.find((c) => /itok2\/callback$/.test(c.route))!.body, { type: 4, data: { content: 'This bot answers only its owner, in a direct message.', flags: 64 } });
  assert.deepEqual(calls.find((c) => /itok3\/callback$/.test(c.route))!.body, { type: 4, data: { content: 'I answer only in a direct message: I opened one for you.', flags: 64 } });
});

test('a slash command from the owner shows as their line and runs', async () => {
  calls.length = 0;
  event('INTERACTION_CREATE', { id: '110000000000000004', token: 'itok4', type: 2, channel_id: DM, user: { id: ADA }, data: { name: 'help' } });
  await until('itok4 callback', () => calls.some((c) => /itok4\/callback$/.test(c.route)), 3000);
  assert.deepEqual(calls.find((c) => /itok4\/callback$/.test(c.route))!.body, { type: 4, data: { content: '/help' } });
  await until('new task reply posted', () => posted().some((c) => /new/.test((c.body as { content: string }).content)), 3000);
});

test('the allowlist takes user ids only', () => {
  assert.throws(() => dc.setDiscordAllow(null, ['@ada']), /17 to 20 digits/);
  assert.deepEqual(dc.setDiscordAllow(null, [ADA, ` ${ADA} `]).allow, [ADA]);
});

test('Disconnect forgets the token, who may write and open link codes', async () => {
  const { code } = dc.discordLink(null);
  const st = dc.discordUnlink(null);
  assert.equal(st.bot, null);
  assert.deepEqual(st.allow, []);
  assert.throws(() => dc.discordLink(null), /token first/);
  await dc.setToken(null, TOKEN);
  await until('gateway socket open', () => !!sock && sock.readyState === 1, 3000);
  dm(ZED, code!);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(dc.discordStatus(null).allow, []);
  dc.discordUnlink(null);
});

test('markdown out, readable text in', () => {
  assert.equal(dc.toDiscord('#### Deep\n**bold**'), '**Deep**\n**bold**');
  assert.equal(dc.fromDiscord(`hi <@${ADA}> and <@!${ZED}>`, { [ADA]: 'Ada Lovelace' }), `hi @Ada Lovelace and @${ZED}`);
  assert.ok(dc.isBotToken(TOKEN));
  assert.ok(!dc.isBotToken('xoxb-1'));
});
