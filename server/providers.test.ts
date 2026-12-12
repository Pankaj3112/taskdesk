import test from 'node:test';
import assert from 'node:assert/strict';
import { accountOf, defaultKeyName, inferProvider, nearAddress, needsKey, parseCodexRateLimits, parseOpenRouterUsage, withCustomKey, type Provider } from './providers.ts';

const claude: Provider = { id: 'claude', kind: 'claude', name: 'Claude', models: ['opus', 'sonnet'] };
const openrouter: Provider = { id: 'openrouter', kind: 'openrouter', name: 'OpenRouter', models: ['moonshotai/kimi-k3.1-pro', 'shared/model'] };
const local: Provider = { id: 'ollama', kind: 'ollama', name: 'Ollama', models: ['shared/model'] };
const providers = [claude, openrouter, local];

test('a model-only task uses the one provider that offers the model', () => {
  assert.equal(inferProvider('moonshotai/kimi-k3.1-pro', 'claude', providers), 'openrouter');
  assert.equal(inferProvider(' opus ', 'openrouter', providers), 'claude');
});

test('an unlisted vendor/model id goes to the one OpenRouter provider', () => {
  assert.equal(inferProvider('moonshotai/kimi-k3.1-pro', 'claude', [claude, { ...openrouter, models: [] }]), 'openrouter');
  assert.equal(inferProvider('moonshotai/kimi-k3.1-pro', 'claude', [claude]), 'claude');
  assert.equal(inferProvider('moonshotai/kimi-k3.1-pro', 'claude', [claude, openrouter, { ...openrouter, id: 'or2' }]), 'claude');
});

test('an unknown or missing model keeps the default provider', () => {
  assert.equal(inferProvider('not-in-the-list', 'openrouter', providers), 'openrouter');
  assert.equal(inferProvider(undefined, 'openrouter', providers), 'openrouter');
  assert.equal(inferProvider('', 'openrouter', providers), 'openrouter');
});

test('a model offered by several providers keeps the default provider', () => {
  assert.equal(inferProvider('shared/model', 'claude', providers), 'claude');
});

test('Antigravity runs on other places only when moved there (not Codex), and keeps an empty "default model" entry', async () => {
  const { elsewhereProblem, runsElsewhere, KINDS, engineOf } = await import('./providers.ts');
  const agy: Provider = { id: 'antigravity', kind: 'antigravity', name: 'Google Antigravity', models: [''] };
  const codex: Provider = { id: 'codex', kind: 'codex', name: 'OpenAI Codex', models: [''] };
  assert.equal(engineOf(agy), 'antigravity');
  assert.equal(elsewhereProblem(agy, 'Build box', 'This Mac', true), null);
  assert.equal(runsElsewhere(agy), false);
  assert.match(elsewhereProblem(codex, 'Build box', 'This Mac', true) ?? '', /runs only on This Mac/);
  assert.deepEqual(KINDS.antigravity.models, ['']);
  assert.equal(KINDS.antigravity.keyOptional, true);
});

test('parseCodexRateLimits reads single and multi-bucket Codex rate-limit snapshots', () => {
  assert.deepEqual(
    parseCodexRateLimits({
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 100, resetsAt: 1_796_485_410, windowDurationMins: 300 },
        secondary: { usedPercent: 42, resetsAt: 1_797_000_000, windowDurationMins: 10080 },
      },
    }),
    [
      { group: 'Codex', window: '5h', pct: 100, resetsAt: 1_796_485_410_000 },
      { group: 'Codex', window: 'week', pct: 42, resetsAt: 1_797_000_000_000 },
    ],
  );
  assert.deepEqual(
    parseCodexRateLimits({
      rateLimitsByLimitId: {
        codex: { limitId: 'codex', limitName: 'Codex', primary: { usedPercent: 25, resetsAt: 1_796_485_410, windowDurationMins: 300 } },
        spark: { limitId: 'spark', limitName: 'GPT-5.3 Spark', primary: { usedPercent: 100, resetsAt: 1_796_489_000, windowDurationMins: 1440 } },
      },
    }),
    [
      { group: 'Codex', window: '5h', pct: 25, resetsAt: 1_796_485_410_000 },
      { group: 'GPT-5.3 Spark', window: 'day', pct: 100, resetsAt: 1_796_489_000_000 },
    ],
  );
  assert.deepEqual(parseCodexRateLimits(null), []);
});

test('parseOpenRouterUsage turns resetting spending caps into usage windows and ignores prepaid balances', () => {
  // Saturday 2026-12-05T14:00:00Z
  const now = Date.UTC(2026, 11, 5, 14, 0, 0);
  assert.deepEqual(parseOpenRouterUsage({ limit: 50, limit_remaining: 0, limit_reset: 'daily' }, now), [
    { group: 'OpenRouter', window: 'day', pct: 100, resetsAt: Date.UTC(2026, 11, 6, 0, 0, 0) },
  ]);
  assert.deepEqual(parseOpenRouterUsage({ limit: 100, limit_remaining: 25, limit_reset: 'weekly' }, now), [
    { group: 'OpenRouter', window: 'week', pct: 75, resetsAt: Date.UTC(2026, 11, 7, 0, 0, 0) },
  ]);
  assert.deepEqual(parseOpenRouterUsage({ limit: 200, limit_remaining: 150, limit_reset: 'monthly' }, now), [
    { group: 'OpenRouter', window: 'month', pct: 25, resetsAt: Date.UTC(2027, 0, 1, 0, 0, 0) },
  ]);
  assert.deepEqual(parseOpenRouterUsage({ limit: 50, limit_remaining: 42.14, limit_reset: null }, now), []);
  assert.deepEqual(parseOpenRouterUsage({ limit: null, limit_remaining: null, limit_reset: null }, now), []);
});

test('codexPlanOf: the ChatGPT plan Codex reports with its rate limits; nothing else', async () => {
  const { codexPlanOf } = await import('./providers.ts');
  assert.equal(codexPlanOf({ rateLimits: { planType: 'plus', primary: { usedPercent: 3 } } }), 'plus');
  assert.equal(codexPlanOf({ rateLimits: { planType: 'unknown' } }), null);
  assert.equal(codexPlanOf({ rateLimits: {} }), null);
  assert.equal(codexPlanOf(null), null);
});

test('custom endpoints: only an address nearby may go without a key by itself (#874)', () => {
  const near = [
    'http://127.0.0.1:4000', 'http://localhost:4000', 'http://[::1]:4000', 'https://[::ffff:127.0.0.1]', 'https://10.0.0.5', 'https://192.168.1.20:8443', 'https://172.20.0.2',
    'https://169.254.10.1', 'https://100.64.0.7', 'https://[fd12:3456::1]', 'https://[fc00::5]', 'https://[fe80::1]', 'https://[febf::1]',
    'https://gpu.local', 'https://proxy.lan', 'https://llm.internal', 'https://gpu.tail0000.ts.net',
  ];
  for (const u of near) assert.equal(nearAddress(u), true, u);
  const far = ['https://api.example.com', 'https://203.0.113.5', 'https://198.51.100.7', 'https://[2001:db8::1]', 'https://[::ffff:203.0.113.5]', 'https://[fd::1]', 'not a url', ''];
  for (const u of far) assert.equal(nearAddress(u), false, u);
});

test('custom endpoints: the default key name comes from the host, so another host never gets this key', () => {
  assert.equal(defaultKeyName('https://llm.example.com'), 'CUSTOM_LLM_EXAMPLE_COM_API_KEY');
  assert.equal(defaultKeyName('https://llm.example.com:8443/api'), 'CUSTOM_LLM_EXAMPLE_COM_API_KEY');
  assert.notEqual(defaultKeyName('https://a.example.com'), defaultKeyName('https://b.example.com'));
  assert.equal(defaultKeyName('not a url'), 'CUSTOM_API_KEY');
  const long = defaultKeyName(`https://${'very-long-name.'.repeat(6)}example.com`);
  assert.match(long, /^[A-Z][A-Z0-9_]{1,63}$/);
  assert.notEqual(long, defaultKeyName(`https://${'very-long-name.'.repeat(6)}example.org`));
});

test('custom endpoints at read time: a key name unless nearby or "No key", /v1 taken off', () => {
  const remote: Provider = { id: 'custom', kind: 'anthropic', name: 'Gateway', baseUrl: 'https://llm.example.com', models: [] };
  assert.equal(withCustomKey(remote).key, 'CUSTOM_LLM_EXAMPLE_COM_API_KEY');
  assert.equal(withCustomKey({ ...remote, key: 'MINE' }).key, 'MINE');
  assert.equal(withCustomKey({ ...remote, keyless: true }).key, undefined);
  assert.equal(withCustomKey({ ...remote, baseUrl: 'http://127.0.0.1:4000' }).key, undefined);
  assert.equal(withCustomKey({ ...remote, baseUrl: 'https://llm.example.com/v1' }).baseUrl, 'https://llm.example.com');
  assert.equal(withCustomKey({ ...local, baseUrl: 'https://llm.example.com' }).key, undefined);
  // The agent loop and Claude Code ask the same rule: a chosen "No key" never needs one; OpenRouter always does.
  assert.equal(needsKey(withCustomKey(remote)), true);
  assert.equal(needsKey(withCustomKey({ ...remote, keyless: true })), false);
  assert.equal(needsKey(local), false);
  assert.equal(needsKey(openrouter), true);
});

test('keyHelperCommand: the kit reads the key from the vaults on every platform, quoted for the shell Claude Code runs it in', async () => {
  const { keyHelperCommand } = await import('./providers.ts');
  const base = { key: 'OPENROUTER_API_KEY' };
  // Mac and Linux: sh quoting (a path with a quote stays one word).
  assert.equal(
    keyHelperCommand({ ...base, platform: 'darwin', node: '/opt/homebrew/bin/node', kit: '/Users/a/.taskdesk/app/kit/bin/taskdesk' }),
    "'/opt/homebrew/bin/node' '/Users/a/.taskdesk/app/kit/bin/taskdesk' secret get OPENROUTER_API_KEY",
  );
  assert.equal(
    keyHelperCommand({ ...base, platform: 'linux', node: '/usr/bin/node', kit: "/home/o'brien/.taskdesk/app/kit/bin/taskdesk" }),
    "'/usr/bin/node' '/home/o'\\''brien/.taskdesk/app/kit/bin/taskdesk' secret get OPENROUTER_API_KEY",
  );
  // Windows: cmd.exe quoting (single quotes mean nothing there; paths often hold spaces).
  const win = keyHelperCommand({ ...base, platform: 'win32', node: 'C:\\Program Files\\nodejs\\node.exe', kit: 'C:\\Users\\Ann Lee\\.taskdesk\\app\\kit\\bin\\taskdesk' });
  assert.equal(win, '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ann Lee\\.taskdesk\\app\\kit\\bin\\taskdesk" secret get OPENROUTER_API_KEY');
  assert.doesNotMatch(win, /'/);
  assert.throws(() => keyHelperCommand({ ...base, key: 'bad; rm -rf /', platform: 'linux', node: 'n', kit: 'k' }));
});

test('accountOf: every Codex or Antigravity provider but the first is an account of its own', () => {
  assert.equal(accountOf({ id: 'codex', kind: 'codex' }), undefined);
  assert.equal(accountOf({ id: 'codex-2', kind: 'codex' }), 'codex-2');
  assert.equal(accountOf({ id: 'antigravity', kind: 'antigravity' }), undefined);
  assert.equal(accountOf({ id: 'antigravity-3', kind: 'antigravity' }), 'antigravity-3');
  assert.equal(accountOf({ id: 'openrouter-2', kind: 'openrouter' }), undefined);
  assert.equal(accountOf({ id: 'kiro-2', kind: 'acp' }), undefined);
  assert.equal(accountOf({ id: 'codex-fb', kind: 'codex' }), undefined, 'an id the add call does not make keeps the own sign-in');
});
