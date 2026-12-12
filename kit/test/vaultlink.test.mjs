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

/** A fake Taskdesk: answers from `vault`, records every call. */
function fake(vault = {}, opts = {}) {
  const calls = []
  sec._setCall((link, p, o = {}) => {
    calls.push({ p, body: o.body })
    if (opts.down) return { status: 0, body: null }
    if (p === '/kitapi/secret/list') return { status: 200, body: { items: Object.keys(vault).map((k) => ({ service: 'taskdesk', name: k, level: vault[k].level ?? 'free', vault: 'keys', checkable: false })), archived: opts.archived ?? [] } }
    if (p === '/kitapi/secret/get') {
      const v = vault[o.body.name]
      if (!v) return { status: 404, body: { error: 'No secret.', ...(opts.archived?.includes(`taskdesk/${o.body.name}`) ? { migrated: true } : {}) } }
      if (v.level === 'never') return { status: 403, body: { error: `${o.body.name} is never for agents.` } }
      if (v.level === 'approval' && !o.body.task) return { status: 403, body: { error: `${o.body.name} asks you first: use it from a task.` } }
      return { status: 200, body: { value: v.value, level: v.level ?? 'free' } }
    }
    if (p === '/kitapi/secret/set') {
      if (opts.refuseSet) return { status: 400, body: { error: 'refused' } }
      vault[o.body.name] = { value: o.body.value }
      return { status: 200, body: { ok: true } }
    }
    if (p === '/kitapi/secret/rm') {
      const had = !!vault[o.body.name]
      delete vault[o.body.name]
      return { status: 200, body: { ok: true, removed: had } }
    }
    return { status: 404, body: {} }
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
    assert.equal(sec.readValueOrThrow('taskdesk', 'ASKS'), 'a')
    assert.equal(calls.at(-1).body.task, 't-1', 'the task goes along: the approval is per task')
  } finally {
    delete process.env.TASKDESK_TASK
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
  assert.throws(() => sec.setItem('taskdesk', 'NEW_ONE', 'x'), /does not answer/)
  assert.equal(sec.keychainRead('taskdesk', 'NEW_ONE'), null)
  fake({}, { refuseSet: true })
  assert.throws(() => sec.setItem('taskdesk', 'NEW_ONE', 'x'), /refused/)
})

test('storing and deleting go to the vaults; deleting also drops the old copy', () => {
  const vault = {}
  fake(vault)
  sec.setItem('taskdesk', 'STORED', 'v')
  assert.equal(vault.STORED.value, 'v')
  assert.equal(sec.keychainRead('taskdesk', 'STORED'), null, 'no local copy')
  sec.keychainWrite('taskdesk', 'STORED', 'old')
  assert.equal(sec.deleteItem('taskdesk', 'STORED'), true)
  assert.equal(vault.STORED, undefined)
  assert.equal(sec.keychainRead('taskdesk', 'STORED'), null)
  // The kit's own entries never go there.
  const calls = fake({})
  sec.setItem('taskdesk', 'TASKDESK_KIT_GATEWAY_TOKEN', 'gw')
  assert.equal(calls.length, 0)
  assert.equal(sec.keychainRead('taskdesk', 'TASKDESK_KIT_GATEWAY_TOKEN'), 'gw')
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
