import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { until } from './testuntil.ts';

// The phone's push stream (GET /api/stream, mobilestream.ts) on a shared server: the bearer token as for every phone
// call, and only events about tasks the person may read (another person's WhatsApp chat never).
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mstream-data-'));
const homes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-mstream-homes-')));
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_PEOPLE_HOME = homes;
process.env.TASKDESK_STREAM_HEARTBEAT_MS = '150';
process.env.TASKDESK_STREAM_GAP_MS = '50';
process.env.TASKDESK_STREAM_LIST_GAP_MS = '50';
for (const u of ['td-ann', 'td-bob']) fs.mkdirSync(path.join(homes, u));
const person = (id: string) => ({ id, name: id, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin: false, git: { name: id, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann'), person('bob')] }));
const work = path.join(homes, 'td-ann', 'work');
fs.mkdirSync(work);

const { reloadPeople } = await import('./people.ts');
const orig = console.error;
console.error = () => {};
reloadPeople();
console.error = orig;
const { addEvent, createTask, deleteTask, updateTask } = await import('./store.ts');
const { mobileHandler, mobileTokenFor } = await import('./mobile.ts');
const { streamCount, MAX_PER_PERSON } = await import('./mobilestream.ts');

const whois = async (ip: string) => (ip === '127.0.0.1' ? undefined : null);
const server = http.createServer(mobileHandler(async () => {}, () => {}, whois));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(homes, { recursive: true, force: true });
});

type Open = { status: number; type: string | undefined; text: () => string; events: () => { event: string; data: string }[]; end: () => void; ended: () => boolean };
function open(token: string | null, query = ''): Promise<Open> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/api/stream${query}`, headers: token ? { authorization: `Bearer ${token}` } : {} }, (res) => {
      let text = '';
      let ended = false;
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => (ended = true));
      res.on('close', () => (ended = true));
      resolve({
        status: res.statusCode ?? 0,
        type: res.headers['content-type'],
        text: () => text,
        events: () =>
          text
            .split('\n\n')
            .map((b) => ({ event: /^event: (.+)$/m.exec(b)?.[1] ?? '', data: /^data: (.+)$/m.exec(b)?.[1] ?? '' }))
            .filter((e) => e.event),
        end: () => req.destroy(),
        ended: () => ended,
      });
    });
    req.on('error', reject);
  });
}
const has = (s: Open, event: string, data?: unknown) => s.events().some((e) => e.event === event && (data === undefined || e.data === JSON.stringify(data)));

test('no token or a wrong one: refused like every phone call', async () => {
  const none = await open(null);
  assert.equal(none.status, 401);
  const wrong = await open('x'.repeat(43));
  assert.equal(wrong.status, 401);
  await until('refused requests end', () => none.ended() && wrong.ended(), 2000);
  assert.equal(streamCount(), 0);
});

test("the stream says when the list or a readable task's chat changes, never another person's WhatsApp chat; heartbeats; close cleans up", async () => {
  const task = createTask({ prompt: 'p', cwd: work, model: 'sonnet', owner: 'ann' });
  const chat = createTask({ prompt: 'chat', cwd: work, model: 'sonnet', owner: 'ann', channel: 'whatsapp' });
  const ann = await open(mobileTokenFor('ann'));
  const bob = await open(mobileTokenFor('bob'));
  assert.equal(ann.status, 200);
  assert.match(ann.type ?? '', /^text\/event-stream/);
  await until('both streams say hello', () => has(ann, 'hello') && has(bob, 'hello'), 3000);
  assert.match(ann.text(), /^retry: \d+$/m);
  await until('a heartbeat comes', () => bob.text().includes(': hb'), 3000);

  // A teammate's task: the list changed and its chat changed (a teammate may read it, like on the web).
  updateTask(task.id, { title: 'new title' });
  addEvent(task.id, { kind: 'assistant', text: 'hi' } as never);
  await until('bob hears of the list and the chat', () => has(bob, 'tasks') && has(bob, 'task', { id: task.id }), 3000, { detail: () => bob.text() });

  // The WhatsApp chat is ann's alone: she hears of it, bob never.
  addEvent(chat.id, { kind: 'assistant', text: 'secret' } as never);
  await until('ann hears of her WhatsApp chat', () => has(ann, 'task', { id: chat.id }), 3000, { detail: () => ann.text() });
  // Bob's stream got its batch for the same change round (a later marker change reaches him), never the chat's id.
  addEvent(task.id, { kind: 'assistant', text: 'marker' } as never);
  const before = bob.events().filter((e) => e.event === 'task').length;
  await until('bob gets the marker', () => bob.events().filter((e) => e.event === 'task').length > before, 3000);
  assert.ok(!bob.text().includes(chat.id), "bob never hears of ann's WhatsApp chat");

  // A deleted task changes the list of everyone who could read it.
  const listBefore = bob.events().filter((e) => e.event === 'tasks').length;
  deleteTask(task.id);
  await until('a deleted task changes the list', () => bob.events().filter((e) => e.event === 'tasks').length > listBefore, 3000);

  // A task that leaves the list (an Inbox conversation no longer listed; its owner's alone) changes the list of its owner.
  const conv = createTask({ prompt: 'conv', cwd: work, model: 'sonnet', owner: 'ann', channel: 'inbox' });
  const count = () => ann.events().filter((e) => e.event === 'tasks').length;
  const hiddenBefore = count();
  updateTask(conv.id, { listed: true });
  await until('a listed conversation changes the list', () => count() > hiddenBefore, 3000);
  const shownBefore = count();
  updateTask(conv.id, { listed: false });
  await until('a task that left the list changes it', () => count() > shownBefore, 3000, { detail: () => ann.text() });
  // No server-wide counter in what goes out.
  assert.ok(!/"v"/.test(bob.text()), bob.text());

  assert.equal(streamCount(), 2);
  ann.end();
  bob.end();
  await until('closed streams are let go', () => streamCount() === 0, 3000);
});

test('a revoked token ends its open stream at the next heartbeat', async () => {
  const s = await open(mobileTokenFor('bob'));
  await until('hello', () => has(s, 'hello'), 3000);
  fs.writeFileSync(path.join(data, 'mobile-tokens', 'bob'), `${'n'.repeat(43)}\n`, { mode: 0o600 });
  await until('the stream ends', () => s.ended(), 3000);
  await until('let go', () => streamCount() === 0, 3000);
});

test(`at most ${MAX_PER_PERSON} streams per person: a new one ends the oldest, which hears it was replaced`, async () => {
  const token = mobileTokenFor('ann');
  const list: Open[] = [];
  for (let i = 0; i < MAX_PER_PERSON; i++) list.push(await open(token));
  await until('all say hello', () => list.every((s) => has(s, 'hello')), 3000);
  const other = await open(mobileTokenFor('bob'));
  const extra = await open(token);
  await until('the oldest stream ends', () => list[0].ended(), 3000);
  assert.ok(has(list[0], 'replaced'), list[0].text());
  assert.equal(streamCount(), MAX_PER_PERSON + 1, "the other person's stream stays");
  assert.ok(!list[1].ended() && !other.ended());
  for (const s of [...list, other, extra]) s.end();
  await until('all let go', () => streamCount() === 0, 3000);
});
