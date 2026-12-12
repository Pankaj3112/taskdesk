// The kit's keys through the vaults (lib/secrets.mjs vault layer, lib/vaultlink.mjs; docs/secrets.md): the vaults
// first, the old local copy only while a key is not moved, never one deleted after the move; refusals carry the reason;
// storing needs Taskdesk to answer; the link itself never leaves the local store. Temp HOME, file store, fake calls.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckvault-')))
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = path.join(root, '.config', 'taskdesk')
process.env.TASKDESK_KIT_SECRETS = 'file'
delete process.env.TASKDESK_KIT_VAULT
delete process.env.TASKDESK_TASK
const sec = await import('../lib/secrets.mjs')
const vl = await import('../lib/vaultlink.mjs')

const LINK = JSON.stringify({ v: 1, url: 'http://127.0.0.1:5270', key: 'tdk_example' })

/** A fake Taskdesk: answers from `vault`, records every call. `vault[name]`: { value, level?, replaced?, conflict? }. */
function fake(vault = {}, opts = {}) {
  const calls = []
  const ans = (status, body) => ({ status, body: { ...body, kitapi: 1 } })
  sec._setCall((link, p, o = {}) => {
    calls.push({ p, body: o.body })
    if (opts.down) return { status: 0, body: null }
    if (opts.old) return { status: 403, body: { error: 'Forbidden' } }
    if (p === '/kitapi/secret/list') return ans(200, { items: Object.keys(vault).map((k) => ({ service: vault[k].service ?? 'taskdesk', name: k, level: vault[k].level ?? 'free', vault: 'keys', checkable: false, ...(vault[k].replaced ? { replaced: true } : {}), ...(vault[k].conflict ? { conflict: true } : {}) })), archived: opts.archived ?? [] })
    if (p === '/kitapi/secret/get') {
      const v = vault[o.body.name]
      if (!v) return ans(404, { error: 'No secret.', ...(opts.archived?.includes(`taskdesk/${o.body.name}`) ? { migrated: true } : {}) })
      if (v.level === 'never') return ans(403, { error: `${o.body.name} is never for agents.` })
      if (v.level === 'approval' && !(o.body.task && o.body.taskKey)) return ans(403, { error: `${o.body.name} asks you first: use it from a task.` })
      return ans(200, { value: v.value, level: v.level ?? 'free' })
    }
    if (p === '/kitapi/secret/set') {
      if (opts.refuseSet) return ans(400, { error: 'refused' })
      vault[o.body.name] = { value: o.body.value }
      return ans(200, { ok: true })
    }
    return ans(404, {})
  })
  return calls
}

test('without a link the kit works on its own store as before', () => {
  sec._setCall(() => assert.fail('no call without a link'))
  sec.setItem('taskdesk', 'LOCAL_ONLY', 'v1')
  assert.equal(sec.getItem('taskdesk', 'LOCAL_ONLY'), 'v1')
  assert.equal(sec.vaultLink(), null)
  assert.equal(sec.deleteItem('taskdesk', 'LOCAL_ONLY'), true)
})

test('linked: the vaults first, the old copy while a key is not moved, never a deleted one', () => {
  fake({})
  sec.setLink(LINK)
  assert.equal(sec.vaultLink()?.key, 'tdk_example')
  // The link stays local and is no key of anyone's: not listed, not moved.
  assert.ok(!sec.listItems().some((i) => i.name === vl.LINK_NAME))
  assert.ok(!sec.localValues().some((i) => i.name === vl.LINK_NAME))

  sec.setLink(LINK)
  const calls = fake({ IN_VAULT: { value: 'from-vault' } })
  sec.keychainWrite('taskdesk', 'IN_VAULT', 'old-copy')
  sec.keychainWrite('taskdesk', 'NOT_MOVED', 'old-only')
  assert.equal(sec.getItem('taskdesk', 'IN_VAULT'), 'from-vault')
  assert.equal(sec.getItem('taskdesk', 'NOT_MOVED'), 'old-only', 'a 404 falls back to the local copy')
  // Cached for a moment: one read only.
  sec.getItem('taskdesk', 'IN_VAULT')
  assert.equal(calls.filter((c) => c.p === '/kitapi/secret/get' && c.body.name === 'IN_VAULT').length, 1)

  // Deleted in Settings › Secrets after the move: the old copy does not come back.
  fake({}, { archived: ['taskdesk/GONE'] })
  sec.keychainWrite('taskdesk', 'GONE', 'old-copy')
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'GONE'), /deleted in Settings › Secrets/)
  assert.equal(sec.listItems().some((i) => i.name === 'GONE'), false)
  assert.equal(sec.hasSecret('GONE'), false)
})

test('a refusal carries its reason; whether a key exists never reads it', () => {
  const calls = fake({ ASKS: { value: 'a', level: 'approval' }, NEVER: { value: 'n', level: 'never' } })
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'NEVER'), /never for agents/)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'ASKS'), /asks you first/)
  process.env.TASKDESK_TASK = 't-1'
  try {
    // The task's id alone is not enough: its session's key goes along.
    assert.throws(() => sec.readValueOrThrow('taskdesk', 'ASKS'), /asks you first/)
    process.env.TASKDESK_TASK_KEY = 'task-key-example'
    assert.equal(sec.readValueOrThrow('taskdesk', 'ASKS'), 'a')
    assert.equal(calls.at(-1).body.task, 't-1', 'the task goes along: the approval is per task')
    assert.equal(calls.at(-1).body.taskKey, 'task-key-example')
  } finally {
    delete process.env.TASKDESK_TASK
    delete process.env.TASKDESK_TASK_KEY
  }
  fake({ ASKS: { value: 'a', level: 'approval' } })
  const before = sec.listItems()
  assert.deepEqual(before.find((i) => i.name === 'ASKS'), { service: 'taskdesk', name: 'ASKS', level: 'approval', vault: 'keys', checkable: false })
  const c2 = fake({ ASKS: { value: 'a', level: 'approval' } })
  assert.equal(sec.exists('taskdesk', 'ASKS'), true)
  assert.ok(!c2.some((c) => c.p === '/kitapi/secret/get'), 'exists() only lists')
})

test('Taskdesk not answering: reads fall back to the old copy, storing is an error (never a silent local copy)', () => {
  fake({}, { down: true })
  sec.keychainWrite('taskdesk', 'OFFLINE', 'old')
  assert.equal(sec.getItem('taskdesk', 'OFFLINE'), 'old')
  assert.throws(() => sec.setItem('taskdesk', 'NEW_ONE', 'x'), /does not answer at http:\/\/127\.0\.0\.1:5270, so the key was not stored/)
  assert.equal(sec.keychainRead('taskdesk', 'NEW_ONE'), null)
  fake({}, { refuseSet: true })
  assert.throws(() => sec.setItem('taskdesk', 'NEW_ONE', 'x'), /refused/)
})

test('storing goes to the vaults and drops the old copy; deleting a vault key is the person\'s click', () => {
  const vault = {}
  const calls = fake(vault)
  sec.keychainWrite('taskdesk', 'STORED', 'old')
  sec.setItem('taskdesk', 'STORED', 'v')
  assert.equal(vault.STORED.value, 'v')
  assert.equal(sec.keychainRead('taskdesk', 'STORED'), null, 'the old copy went with the new value')
  sec.keychainWrite('taskdesk', 'STORED', 'old')
  assert.deepEqual(sec.removeKey('taskdesk', 'STORED'), { local: true, inVault: true })
  assert.equal(vault.STORED.value, 'v', 'the kit never deletes in the vaults')
  assert.ok(!calls.some((c) => c.p === '/kitapi/secret/rm'))
  // The kit's own entries never go there.
  const c2 = fake({})
  sec.setItem('taskdesk', 'TASKDESK_KIT_GATEWAY_TOKEN', 'gw')
  assert.equal(c2.length, 0)
  assert.equal(sec.keychainRead('taskdesk', 'TASKDESK_KIT_GATEWAY_TOKEN'), 'gw')
})

test('another level, a new value or deleted: the old copy goes and is never read, also while Taskdesk is down', () => {
  for (const n of ['RAISED', 'NEVERED', 'ROTATED', 'DELETED', 'CLASH', 'PLAIN']) sec.keychainWrite('taskdesk', n, `old-${n}`)
  fake({ RAISED: { value: 'r', level: 'approval' }, NEVERED: { value: 'n', level: 'never' }, ROTATED: { value: 'new', replaced: true }, CLASH: { value: 'vault', conflict: true }, PLAIN: { value: 'old-PLAIN' } }, { archived: ['taskdesk/DELETED'] })
  sec.listItems()
  for (const n of ['RAISED', 'NEVERED', 'ROTATED', 'DELETED']) assert.equal(sec.keychainRead('taskdesk', n), null, `${n}: old copy deleted`)
  assert.equal(sec.keychainRead('taskdesk', 'CLASH'), 'old-CLASH', 'a conflict keeps both until the person picks')
  assert.equal(sec.keychainRead('taskdesk', 'PLAIN'), 'old-PLAIN', 'an unchanged free key keeps its copy (rollback)')
  // Taskdesk goes down, and an old copy shows up again (another program, an older kit): still never read.
  fake({}, { down: true })
  for (const n of ['RAISED', 'NEVERED', 'ROTATED', 'DELETED']) sec.keychainWrite('taskdesk', n, `old-${n}`)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'RAISED'), /Asks you.*does not answer/)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'NEVERED'), /Never for agents/)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'ROTATED'), /newer value/)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'DELETED'), /deleted in Settings/)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'CLASH'), /another value/)
  assert.equal(sec.getItem('taskdesk', 'PLAIN'), 'old-PLAIN')
  assert.equal(sec.hasSecret('DELETED'), false)
  assert.equal(sec.hasSecret('RAISED'), true)
  // An older Taskdesk after a rollback (no kit API marker): not linked, the same guards hold.
  fake({}, { old: true })
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'NEVERED'), /Never for agents/)
  assert.equal(sec.getItem('taskdesk', 'PLAIN'), 'old-PLAIN')
  assert.throws(() => sec.setItem('taskdesk', 'NEW_TWO', 'x'), /does not know this kit's link/)
  // The service on a computer: a change it made drops the copy at once.
  sec.keychainWrite('taskdesk', 'LATER', 'old')
  assert.equal(sec.dropLocalCopy('taskdesk', 'LATER', 'never'), true)
  assert.equal(sec.keychainRead('taskdesk', 'LATER'), null)
  assert.throws(() => sec.readValueOrThrow('taskdesk', 'LATER'), /Never for agents/)
  // `secret tidy` deletes what a fresh list names.
  sec.keychainWrite('taskdesk', 'TIDY_ME', 'old')
  fake({ TIDY_ME: { value: 'v', replaced: true } })
  assert.equal(sec.tidyNow(), 1)
  assert.equal(sec.keychainRead('taskdesk', 'TIDY_ME'), null)
})

test('a Mac moves keys of every service the kit stored, never the kit\'s own or other programs\' items (fake Keychain)', () => {
  const kc = new Map([
    ['taskdesk/LINEAR_API_KEY', 'lin'],
    ['acme-stripe/live', 'sk_live_example'],
    ['taskdesk-claude-tokens/ann@example.com', 'oauth-token'],
    ['taskdesk-vault/_single/keys', 'vault-key'],
    ['Chrome Safe Storage/Chrome', 'not ours'],
  ])
  const arg = (a, f) => a[a.indexOf(f) + 1]
  sec._setKeychain((a) => {
    const k = `${arg(a, '-s')}/${arg(a, '-a')}`
    if (a[0] === 'dump-keychain') return { ok: true, err: '', out: [...kc.keys()].map((x) => { const i = x.indexOf('/'); return `keychain: "/Users/x/login.keychain-db"\nversion: 512\nclass: "genp"\nattributes:\n    "acct"<blob>="${x.slice(i + 1)}"\n    "svce"<blob>="${x.slice(0, i)}"` }).join('\n') + '\nkeychain: "/Users/x/login.keychain-db"\nclass: "inet"\nattributes:\n    "acct"<blob>="web"\n    "srvr"<blob>="example.com"\n' }
    if (a[0] === 'find-generic-password') return kc.has(k) ? { ok: true, out: `${kc.get(k)}\n`, err: '' } : { ok: false, out: '', err: '' }
    if (a[0] === 'add-generic-password') return kc.set(k, Buffer.from(arg(a, '-X'), 'hex').toString('utf8')), { ok: true, out: '', err: '' }
    if (a[0] === 'delete-generic-password') return { ok: kc.delete(k), out: '', err: '' }
    return { ok: false, out: '', err: '' }
  })
  try {
    sec.setLocalOnly(true)
    // The kit stored acme-stripe/live itself (`--service`): its meta names the service.
    sec.touchMeta('acme-stripe', 'live')
    sec.touchMeta('taskdesk-claude-tokens', 'ann@example.com')
    assert.deepEqual(sec.localValues().map((i) => `${i.service}/${i.name}=${i.value}`), ['taskdesk/LINEAR_API_KEY=lin', 'acme-stripe/live=sk_live_example'])
  } finally {
    sec._setKeychain(null)
    sec.setLocalOnly(false)
  }
})

test('the Keychain dump: generic passwords only, an item without an account is skipped', () => {
  const dump = 'keychain: "k"\nclass: "genp"\nattributes:\n    "acct"<blob>="A"\n    "svce"<blob>="s1"\nkeychain: "k"\nclass: "genp"\nattributes:\n    "acct"<blob>=<NULL>\n    "svce"<blob>="s2"\nkeychain: "k"\nclass: "inet"\nattributes:\n    "acct"<blob>="B"\n    "svce"<blob>="s3"\n'
  assert.deepEqual(sec.parseKeychainDump(dump), [{ service: 's1', account: 'A' }])
})

test('the link: loopback http only, v1', () => {
  assert.equal(vl.parseLink(LINK)?.url, 'http://127.0.0.1:5270')
  assert.equal(vl.parseLink(JSON.stringify({ v: 1, url: 'https://example.com', key: 'tdk_x' })), null)
  assert.equal(vl.parseLink(JSON.stringify({ v: 1, url: 'http://192.0.2.1:5270', key: 'tdk_x' })), null)
  assert.equal(vl.parseLink(JSON.stringify({ v: 2, url: 'http://127.0.0.1:5270', key: 'tdk_x' })), null)
  assert.equal(vl.parseLink('nope'), null)
  assert.equal(vl.parseLink(null), null)
})

test('callLink: a real request with the key as Bearer, synchronously; no answer is status 0', async () => {
  const seen = []
  const server = http.createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: b })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ value: 'v' }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  // callLink blocks this thread, so it runs in a child that the server here answers.
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { callLink } from ${JSON.stringify(path.resolve(import.meta.dirname, '../lib/vaultlink.mjs'))}; process.stdout.write(JSON.stringify(callLink({ url: ${JSON.stringify(url)}, key: 'tdk_k' }, '/kitapi/secret/get', { body: { name: 'A' } })))`], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  child.stdout.on('data', (c) => (out += c))
  await new Promise((r) => child.on('exit', r))
  server.close()
  assert.deepEqual(JSON.parse(out), { status: 200, body: { value: 'v' } })
  assert.equal(seen[0].url, '/kitapi/secret/get')
  assert.equal(seen[0].auth, 'Bearer tdk_k')
  assert.deepEqual(JSON.parse(seen[0].body), { name: 'A' })
  assert.deepEqual(vl.callLink({ url: 'http://127.0.0.1:9', key: 'k' }, '/kitapi/ping', { timeoutMs: 2000 }).status, 0)
})
