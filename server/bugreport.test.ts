// Bug reports to the Taskdesk team: masking, the technical trail, building, sending and the offer card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-bugreport-'));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
delete process.env.TASKDESK_REPORT_URL;

const br = await import('./bugreport.ts');
const store = await import('./store.ts');
const { saveSettings, getSettings } = await import('./settings.ts');

const ok = (status = 200, body: unknown = { ok: true }) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('mask: secrets, emails, phones, IPs, homes, tailnet hosts and known words', () => {
  // Fake values, put together at run time so secret scanners do not flag the test itself.
  const fake = ['sk', 'ant', 'api03', 'AbCdEf12345' + '67890abcdef1234'].join('-');
  const text = `ANTHROPIC_API_KEY=${fake} mail anna@example.com call +49 6221 1234567 from 192.0.2.10 in /home/td-alice/repo on box.tail1234.ts.net by Alice Example token: ${'abcdef'}123456`;  // private-scan: allow fake test values for the masking
  const m = br.mask(text, ['Alice Example', 'Alice']);
  assert.ok(!m.includes('sk-ant'), m);
  assert.ok(!m.includes('anna@example.com'));
  assert.ok(!m.includes('1234567'));
  assert.ok(!m.includes('192.0.2.10'));
  assert.ok(!m.includes('td-alice'));
  assert.ok(!m.includes('tail1234'));
  assert.ok(!m.includes('Alice'));
  assert.ok(!m.includes('abcdef123456'));
  // Code stays readable.
  assert.equal(br.mask('TypeError: x is undefined at server/runner.ts:120:5 (127.0.0.1)', []), 'TypeError: x is undefined at server/runner.ts:120:5 (127.0.0.1)');
  assert.equal(br.mask('Chrome/140.0.0.0 Safari', []), 'Chrome/140.0.0.0 Safari');  // private-scan: allow a browser version, not an address
  assert.equal(br.mask('http://192.0.2.7:80/x', []), 'http://[ip]:80/x');
});

test('trailOf: no chat text, failures and errors kept, repeats folded', () => {
  const at = Date.UTC(2026, 0, 1, 10, 0, 0);
  const evs = [
    { id: '1', at, kind: 'user', text: 'my secret plan', by: undefined },
    { id: '2', at, kind: 'assistant', text: 'private answer' },
    { id: '3', at, kind: 'tool', name: 'Read', summary: 'a' },
    { id: '4', at, kind: 'tool', name: 'Read', summary: 'b' },
    { id: '5', at, kind: 'tool', name: 'mcp__taskdesk__schedule', summary: 'bad cron', isError: true },
    { id: '6', at, kind: 'error', text: 'Claude Code process exited with code 1' },
  ] as never;
  const t = br.trailOf(evs);
  const all = t.join('\n');
  assert.ok(!all.includes('secret plan') && !all.includes('private answer'));
  assert.ok(all.includes('tool Read ×2'));
  assert.ok(all.includes('FAILED: bad cron'));
  assert.ok(all.includes('ERROR Claude Code process exited'));
});

test('buildReport: parts can be left out; preview hides the image bytes', () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  store.addEvent(t.id, { kind: 'error', text: 'Boom at /home/td-bob/x' });
  const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]).toString('base64');
  const full = br.buildReport({ person: null, text: 'It broke', task: store.getTask(t.id), screenshot: png, client: { platform: 'web', version: '1' } });
  assert.equal(full.schema, 'taskdesk.bug-report/1');
  assert.equal(full.task?.error, 'Boom at ~/x');
  assert.ok(full.app && full.system && full.client);
  assert.ok(full.screenshot?.startsWith('data:image/png'));
  assert.match(String(br.previewOf(full).screenshot), /^\[image, /);
  const bare = br.buildReport({ person: null, text: 'x', task: store.getTask(t.id), include: { system: false, errors: false, steps: false, screenshot: false }, screenshot: png });
  assert.equal(bare.app, undefined);
  assert.equal(bare.task, undefined);
  assert.equal(bare.screenshot, undefined);
  assert.equal(br.screenshotOf('data:image/png;base64,AAAA'), null, 'not a PNG');
});

test('buildReport: the phone\'s performance lines go after its errors, marked, only with errors', () => {
  const perf = ['day 2026-12-10T00:00:00Z – 2026-12-11T00:00:00Z: scroll hitches 4.2 ms/s, no hangs', 'hang 2026-12-11T08:00:00Z 1200 ms: Taskdesk +0x1a2b < SwiftUI +0x99', ...Array.from({ length: 8 }, (_, i) => `hang ${i}`)];
  const r = br.buildReport({ person: null, text: 'Slow', clientErrors: ['GET /api/tasks: offline'], clientPerf: perf });
  const client = r.errors?.client ?? [];
  assert.equal(client.at(-7), 'GET /api/tasks: offline');
  assert.equal(client.filter((l) => l.startsWith('perf: ')).length, 6, 'at most six lines');
  assert.equal(client.at(-1), 'perf: hang 7');
  const off = br.buildReport({ person: null, text: 'Slow', clientPerf: perf, include: { errors: false } });
  assert.equal(off.errors, undefined);
});

test('deliver: sent, refused on 400, kept on anything else', async () => {
  const a = await br.sendReport({ person: null, text: 'one' }, ok());
  assert.equal(a.status, 'sent');
  const b = await br.sendReport({ person: null, text: 'two' }, ok(400, { ok: false, error: 'invalid' }));
  assert.equal(b.status, 'refused');
  const c = await br.sendReport({ person: null, text: 'three' }, ok(503, { ok: false, error: 'paused' }));
  assert.equal(c.status, 'kept');
  const d = await br.sendReport({ person: null, text: 'four' }, async () => {
    throw new Error('offline');
  });
  assert.equal(d.status, 'kept');
  // Hourly retry sends the kept ones.
  await br.retryKept(Date.now() + 3600_000, ok());
  assert.equal(br.getStored(c.id)?.status, 'sent');
  assert.equal(br.getStored(b.id)?.status, 'refused');
  assert.deepEqual(br.reportsOf(null).map((r) => r.text).sort(), ['four', 'one', 'three', 'two']);
});

test('reportUrl: default, off, custom', () => {
  assert.equal(br.reportUrl({}), br.DEFAULT_REPORT_URL);
  assert.equal(br.reportUrl({ TASKDESK_REPORT_URL: 'off' }), null);
  assert.equal(br.reportUrl({ TASKDESK_REPORT_URL: 'https://reports.example.com/in' }), 'https://reports.example.com/in');
});

test('offerReport: a card once per error, not for limits, not when off; Send carries the note', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  assert.equal(br.offerReport(t.id, 'error', 'You have hit your usage limit').ok, false);
  assert.equal(br.offerReport(t.id, 'error', 'Kiro is not installed on this server (sudo /opt/taskdesk-deploy/scripts/install-acp-agent.sh kiro)').ok, false, 'a setup step, not a bug');
  assert.equal(br.offerReport(t.id, 'error', 'TypeError: cannot read properties of undefined').ok, true);
  const card = store.getEvents(t.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'bug') as Extract<ReturnType<typeof store.getEvents>[number], { kind: 'ask' }>;
  assert.ok(card);
  assert.equal(br.offerReport(t.id, 'error', 'TypeError: cannot read properties of undefined').ok, false, 'a card is open');
  assert.equal(card.options[0].reply, 'bug-github', 'GitHub is the first, preferred option');
  assert.ok(card.options.some((o) => o.reply === 'bug-send'));
  const id = (card.proposal as { report: string }).report;
  const gh = await br.answerOffer(t.id, id, 'bug-github', '');
  assert.equal(gh.close, false, 'the route starts the task and closes the card');
  assert.equal(gh.body.open, 'github');
  assert.equal(br.getStored(id)?.status, 'offered');
  const look = await br.answerOffer(t.id, id, 'bug-look', '');
  assert.equal(look.close, false);
  assert.equal(look.body.open, 'report');
  const sent = await br.answerOffer(t.id, id, 'bug-send', 'It happened after I clicked Archive', { platform: 'ios' }, ok());
  assert.equal(sent.close, true);
  const s = br.getStored(id)!;
  assert.equal(s.status, 'sent');
  assert.equal(s.report.text, 'It happened after I clicked Archive');
  assert.equal(s.report.source, 'error');
  assert.equal(s.report.client?.platform, 'ios');

  const t2 = store.createTask({ prompt: 'y', cwd: dir, model: 'opus' });
  assert.equal(br.offerReport(t2.id, 'orchestrator', 'The schedule tool failed with an internal error').ok, true);
  const c2 = store.getEvents(t2.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'bug') as Extract<ReturnType<typeof store.getEvents>[number], { kind: 'ask' }>;
  await br.answerOffer(t2.id, (c2.proposal as { report: string }).report, 'bug-never', '');
  assert.equal(getSettings(null).bugOffers, false);
  const t3 = store.createTask({ prompt: 'z', cwd: dir, model: 'opus' });
  assert.equal(br.offerReport(t3.id, 'error', 'Another crash').ok, false);
  saveSettings({ bugOffers: true }, null);
});

test('githubReportPrompt: the repo, the guide, the masked report, a card before posting', async () => {
  const { githubReportPrompt } = await import('./prompts.ts');
  const p = githubReportPrompt({ n: 'Alice', repo: 'taskdeskdev/taskdesk', kind: 'bug', note: 'It broke\nafter Archive', report: '{"x":1}', fromTask: 'abc123' });
  assert.match(p, /taskdeskdev\/taskdesk/);
  assert.match(p, /CONTRIBUTING\.md/);
  assert.match(p, /> It broke\n> after Archive/);
  assert.match(p, /taskdesk github login/);
  assert.match(p, /before you post/);
  assert.doesNotMatch(p, /git commit -s/);
  assert.match(p, /Do not merge/);
  assert.match(githubReportPrompt({ n: 'A', repo: 'r/r', kind: 'idea', note: '', report: '{}' }), /feature request/);
  assert.equal(br.reportRepo({}), 'taskdeskdev/taskdesk');
  assert.equal(br.reportRepo({ TASKDESK_REPORT_REPO: 'me/fork' }), 'me/fork');
});
