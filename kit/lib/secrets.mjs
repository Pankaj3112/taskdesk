// Keys live in the macOS Keychain (generic passwords, service "taskdesk"), never in a file.
// On Linux (a server, e.g. a person's user on a Taskdesk server) there is no Keychain: keys go into one file only that user
// can read (~/.config/taskdesk/secrets.json, mode 600, its folder 700), and Claude Code's own login and its
// connector logins (mcpOAuth) live in ~/.claude/.credentials.json, as Claude Code keeps them there.
// TASKDESK_KIT_SECRETS=file uses the file store on macOS too (tests).
//
// Since the move into Taskdesk's vaults (docs/secrets.md): once Taskdesk has linked this kit (TASKDESK_KIT_VAULT in the
// store above), every key is read and written in the person's vaults through the service (vaultlink.mjs), at the
// key's level. The store above then keeps only the kit's own entries (the link, the gateway key) and, read only, the
// copies from before the move; a key is read from there only while Taskdesk does not answer or has not moved it yet.
// The service itself uses this file in its own process with setLocalOnly() (it reads its vaults directly).
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { CONFIG_DIR, HOME, readJson, tryRun, writeJson } from './util.mjs'
import { APP_TOKEN_KEY, appTokenAt } from './github.mjs'
import { builtinSecret } from './googleclient.mjs'
import { LINK_NAME, callLink, parseLink } from './vaultlink.mjs'

const SERVICE = 'taskdesk'
const MAC = process.platform === 'darwin' && process.env.TASKDESK_KIT_SECRETS !== 'file'
/** Where the keys are: "keychain" (macOS) or "file". */
export const secretBackend = () => (MAC ? 'keychain' : 'file')
export const STORE = path.join(CONFIG_DIR, 'secrets.json')
const CLAUDE_CREDS = path.join(HOME, '.claude', '.credentials.json')

// Linux file store: { "<service>": { "<account>": "<value>" } }; Claude Code's login item maps to its own file.
const fileRead = (service, account) =>
  service === 'Claude Code-credentials' ? (readJson(CLAUDE_CREDS, null) ? JSON.stringify(readJson(CLAUDE_CREDS)) : null) : (readJson(STORE, {})[service]?.[account] ?? null)
function saveStore(all) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true, mode: 0o700 })
  fs.chmodSync(path.dirname(STORE), 0o700)
  writeJson(STORE, all)
}
function fileWrite(service, account, value) {
  if (service === 'Claude Code-credentials') return writeJson(CLAUDE_CREDS, JSON.parse(value))
  const all = readJson(STORE, {})
  all[service] = { ...all[service], [account]: value }
  saveStore(all)
  touchMeta(service, account)
}
function fileDelete(service, account) {
  const all = readJson(STORE, {})
  if (all[service]?.[account] === undefined) return false
  delete all[service][account]
  if (!Object.keys(all[service]).length) delete all[service]
  saveStore(all)
  touchMeta(service, account, null)
  return true
}

// ---------- Metadata (no values): when a key was stored, and its last check ----------

/** { "<service>": { "<account>": { updatedAt, check?: { ok, at, detail } } } }, 600 next to the store. */
export const META = path.join(CONFIG_DIR, 'secrets-meta.json')
export const readMeta = () => readJson(META, {})
/** patch null: forget the entry; else merge it in (updatedAt now when the patch has no check). */
export function touchMeta(service, account, patch = {}) {
  const all = readMeta()
  if (patch === null) {
    if (!all[service]?.[account]) return
    delete all[service][account]
    if (!Object.keys(all[service]).length) delete all[service]
  } else {
    all[service] = { ...all[service], [account]: { ...all[service]?.[account], ...(patch.check ? {} : { updatedAt: new Date().toISOString() }), ...patch } }
  }
  fs.mkdirSync(path.dirname(META), { recursive: true, mode: 0o700 })
  writeJson(META, all)
}

/** A service name for --service (Keychain style: acme-stripe, taskdesk), an account/key name in it. */
export const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,199}$/
export const DEFAULT_SERVICE = 'taskdesk'
/** Services the kit keeps for itself (accounts, backups, Chrome cookies): never listed, read or written as keys. */
const OWN = new Set(['taskdesk-accounts', 'taskdesk-login-backup', 'taskdesk-chrome', 'taskdesk-app', 'taskdesk-test', 'taskdesk-vault'])
export function checkItem(service, name) {
  if (!SERVICE_NAME.test(service) || OWN.has(service)) throw new Error(`Not a service for keys: ${service}`)
  if (!ACCOUNT_NAME.test(name)) throw new Error(`Not a key name: ${name}`)
}
// ---------- The vaults (through the Taskdesk service) ----------

/** The kit's own entries: always in the local store, never in the vaults. */
const INTERNAL = new Set([LINK_NAME, 'TASKDESK_KIT_GATEWAY_TOKEN', APP_TOKEN_KEY])
export const isInternal = (service, name) => service === SERVICE && INTERNAL.has(name)
let localOnly = process.env.TASKDESK_KIT_VAULT === 'off'
/** The service's own process: its vaults are its own files, never a call to itself. */
export const setLocalOnly = (on = true) => {
  localOnly = on
  resetVaultCache()
}
let linkCache
let callImpl = callLink
const values = new Map()
let listCache = null
const TTL = 30_000
/** Why the last read in the vaults gave nothing (asks the person, never for agents, …), for the command's message. */
let lastWhy = null
export const lastVaultError = () => lastWhy
export function resetVaultCache() {
  linkCache = undefined
  values.clear()
  listCache = null
}
/** For tests: another call function ({ status, body } like callLink). */
export const _setCall = (fn) => {
  callImpl = fn ?? callLink
  resetVaultCache()
}
/** The link Taskdesk wrote, or null (none: the kit works on its own store as before). */
export function vaultLink() {
  if (localOnly) return null
  if (linkCache === undefined) linkCache = parseLink(keychainRead(SERVICE, LINK_NAME))
  return linkCache
}
/** `taskdesk secret link --stdin`: Taskdesk hands over the link (only it knows the key's hash). */
export function setLink(raw) {
  if (!parseLink(raw)) throw new Error('Not a Taskdesk link.')
  keychainWrite(SERVICE, LINK_NAME, raw)
  resetVaultCache()
}
const cacheKey = (service, name) => `${service}/${name}`
const call = (path, opts) => {
  const link = vaultLink()
  return link ? callImpl(link, path, opts) : { status: 0, body: null }
}

/** A read in the vaults: { value } | { local } (not there, or Taskdesk does not answer: the old copy) | { error }. */
function vaultGet(service, name) {
  if (!vaultLink()) return { local: true }
  const k = cacheKey(service, name)
  const hit = values.get(k)
  if (hit && Date.now() - hit.at < TTL) return { value: hit.value }
  const task = process.env.TASKDESK_TASK
  const r = call('/kitapi/secret/get', { body: { name, service, ...(task ? { task } : {}), by: 'kit' }, timeoutMs: 50_000 })
  if (r.status === 200 && typeof r.body?.value === 'string') {
    values.set(k, { value: r.body.value, at: Date.now() })
    return { value: r.body.value }
  }
  // Deleted in the vaults after the move: the old copy must not come back.
  if (r.status === 404 && r.body?.migrated) return { error: `No key ${name} (deleted in Settings › Secrets).` }
  if (r.status === 404 || r.status === 0 || r.status === 401) return { local: true }
  return { error: r.body?.error ?? `Taskdesk answered ${r.status} for ${name}.` }
}

/** The vaults' list (names, levels, checks; never a value), cached for a moment; null when not linked or no answer. */
function vaultList() {
  if (!vaultLink()) return null
  if (listCache && Date.now() - listCache.at < TTL) return listCache.items
  const r = call('/kitapi/secret/list', { method: 'GET' })
  if (r.status !== 200 || !Array.isArray(r.body?.items)) return null
  listCache = { items: r.body.items, archived: new Set(r.body.archived ?? []), at: Date.now() }
  return listCache.items
}
const inVault = (service, name) => (vaultList() ?? []).some((i) => i.service === service && i.name === name)
const archivedInVault = (service, name) => !!listCache?.archived?.has(cacheKey(service, name))

/** A key's value: the vaults first (at its level), else the old local copy. null with lastVaultError() set when the
 *  vaults refused (asks the person, never for agents). */
export function readValue(service, name) {
  lastWhy = null
  if (isInternal(service, name) || OWN.has(service)) return keychainRead(service, name)
  const r = vaultGet(service, name)
  if ('value' in r) return r.value
  if (r.error) {
    lastWhy = r.error
    return null
  }
  return keychainRead(service, name)
}
/** Like readValue, but a refusal is an error with the reason (for `taskdesk secret get`). */
export function readValueOrThrow(service, name) {
  const v = readValue(service, name)
  if (v === null && lastWhy) throw new Error(lastWhy)
  return v
}
/** Whether a key is there, without reading it (no approval is asked for this). */
export function exists(service, name) {
  if (isInternal(service, name) || !vaultLink()) return service === SERVICE && MAC ? tryRun('security', ['find-generic-password', '-s', SERVICE, '-a', name]).ok : keychainRead(service, name) !== null
  if (vaultList() === null) return keychainRead(service, name) !== null
  return inVault(service, name) || (!archivedInVault(service, name) && keychainRead(service, name) !== null)
}
/** Stores a value: in the vaults when linked (an error when Taskdesk does not answer), else locally. */
function writeValue(service, name, value) {
  if (isInternal(service, name) || !vaultLink()) {
    keychainWrite(service, name, value)
    if (MAC) touchMeta(service, name)
    return
  }
  const r = call('/kitapi/secret/set', { body: { name, service, value } })
  if (r.status !== 200) throw new Error(r.status === 0 ? 'Taskdesk does not answer: start it, then store the key again.' : (r.body?.error ?? `Taskdesk answered ${r.status}.`))
  resetVaultCache()
}
/** Deletes a key: in the vaults (to their archive) and its old local copy. */
function removeValue(service, name) {
  let ok = false
  if (!isInternal(service, name) && vaultLink()) {
    const r = call('/kitapi/secret/rm', { body: { name, service } })
    ok = r.status === 200 && r.body?.removed === true
    resetVaultCache()
  }
  const local = keychainDelete(service, name)
  if (local && MAC) touchMeta(service, name, null)
  return ok || local
}

export const getItem = (service, name) => (checkItem(service, name), readValue(service, name))
export function setItem(service, name, value) {
  checkItem(service, name)
  writeValue(service, name, value)
}
export function deleteItem(service, name) {
  checkItem(service, name)
  return removeValue(service, name)
}

/** Every key with its service, when it was stored and its last check (never a value): the vaults' and the local
 *  ones not moved there. macOS: the kit's own service. */
export function listItems() {
  const vault = vaultList()
  // The kit's own entries are listed as before (they stay in its store); only the link itself never shows.
  const local = listLocalItems().filter((i) => !(i.service === SERVICE && i.name === LINK_NAME))
  if (!vault) return local
  const seen = new Set(vault.map((i) => cacheKey(i.service, i.name)))
  const rows = [...vault.map((i) => ({ service: i.service, name: i.name, level: i.level, vault: i.vault, ...(typeof i.checkable === 'boolean' ? { checkable: i.checkable } : {}), ...(i.updatedAt ? { updatedAt: i.updatedAt } : {}), ...(i.check ? { check: i.check } : {}) })), ...local.filter((i) => !seen.has(cacheKey(i.service, i.name)) && !archivedInVault(i.service, i.name))]
  return rows.sort((a, b) => (a.service === b.service ? a.name.localeCompare(b.name) : a.service === DEFAULT_SERVICE ? -1 : b.service === DEFAULT_SERVICE ? 1 : a.service.localeCompare(b.service)))
}

/** The local store's keys (the kit's own and, read only, those from before the move), with their values: for the move. */
export function localValues() {
  return listLocalItems()
    .filter((i) => !isInternal(i.service, i.name))
    .map((i) => ({ service: i.service, name: i.name, value: keychainRead(i.service, i.name) }))
    .filter((i) => typeof i.value === 'string' && i.value !== '')
}

/** The local store's keys (names only). */
export function listLocalItems() {
  const meta = readMeta()
  const rows = MAC ? listLocalSecrets().map(name => [DEFAULT_SERVICE, name]) : Object.entries(readJson(STORE, {})).flatMap(([s, accts]) => (OWN.has(s) || !SERVICE_NAME.test(s) || !accts || typeof accts !== 'object' ? [] : Object.keys(accts).map(a => [s, a])))
  return rows
    .map(([service, name]) => ({ service, name, ...(meta[service]?.[name]?.updatedAt ? { updatedAt: meta[service][name].updatedAt } : {}), ...(meta[service]?.[name]?.check ? { check: meta[service][name].check } : {}) }))
    .sort((a, b) => (a.service === b.service ? a.name.localeCompare(b.name) : a.service === DEFAULT_SERVICE ? -1 : b.service === DEFAULT_SERVICE ? 1 : a.service.localeCompare(b.service)))
}

/** Reads a generic password; null when there is none. Non-ASCII values come back as hex from `-w`. */
export function keychainRead(service, account) {
  if (!MAC) return fileRead(service, account)
  const r = tryRun('security', ['find-generic-password', '-s', service, '-a', account, '-g'])
  if (!r.ok) return null
  const hex = r.err.match(/^password: 0x([0-9A-Fa-f]*)/m)
  if (hex) return Buffer.from(hex[1], 'hex').toString('utf8')
  const w = tryRun('security', ['find-generic-password', '-s', service, '-a', account, '-w'])
  return w.ok ? w.out.replace(/\n$/, '') : null
}

/**
 * Writes a generic password (as hex, the way Claude Code writes its own). Not through `security -i`:
 * that cuts lines at about 4 KB and would silently store a truncated value.
 */
export function keychainWrite(service, account, value) {
  if (!MAC) return fileWrite(service, account, value)
  const r = tryRun('security', ['add-generic-password', '-U', '-s', service, '-a', account, '-X', Buffer.from(value, 'utf8').toString('hex')])
  if (!r.ok || keychainRead(service, account) !== value) throw new Error(`Keychain write failed for ${service}/${account}`)
}

export const keychainDelete = (service, account) => (!MAC ? fileDelete(service, account) : tryRun('security', ['delete-generic-password', '-s', service, '-a', account]).ok)

// GITHUB_APP_TOKEN is not stored: it is the GitHub App's current token (lib/github.mjs), renewed every 30 minutes.
/** A stored key, else a built-in one (Taskdesk's own Google client, lib/googleclient.mjs), else null. */
export const getSecret = name =>
  name === APP_TOKEN_KEY ? appTokenAt(CONFIG_DIR) : (readValue(SERVICE, name) ?? builtinSecret(name, n => (exists(SERVICE, n) ? '' : null)))
/** Whether the person stored this key themselves (not a built-in default). */
export const ownSecret = name => (name === APP_TOKEN_KEY ? appTokenAt(CONFIG_DIR) !== null : exists(SERVICE, name))

/** Whether a key is there (stored, or built in). Never reads a vault value, so it never asks the person. */
export const hasSecret = name => (name === APP_TOKEN_KEY ? appTokenAt(CONFIG_DIR) !== null : exists(SERVICE, name) || builtinSecret(name, n => (exists(SERVICE, n) ? '' : null)) !== null)

/** Whether a key is stored, without reading its value (Keychain: attributes only). */
export const secretExists = name => (name === APP_TOKEN_KEY ? hasSecret(name) : exists(SERVICE, name))

/** Asks for the value on the terminal with hidden input and stores it. */
export function promptSecret(name, hint) {
  if (hint) console.error(hint)
  const r = spawnSync('/bin/bash', ['-c', 'read -r -s -p "$1" v </dev/tty; echo >&2; printf %s "$v"', '_', `${name} (input hidden): `], {
    stdio: ['inherit', 'pipe', 'inherit'],
    encoding: 'utf8',
  })
  const value = r.stdout ?? ''
  if (!value) return false
  setSecret(name, value)
  return true
}

export function setSecret(name, value) {
  writeValue(SERVICE, name, value)
}

/** Stores several keys at once ({ NAME: value }); on Linux in one write. Returns the names stored. */
export function setSecrets(values) {
  const names = Object.keys(values).filter(n => typeof values[n] === 'string' && values[n] !== '')
  for (const n of names) if (!/^[A-Za-z0-9_]+$/.test(n)) throw new Error(`Not a key name: ${n}`)
  if (MAC || vaultLink()) {
    for (const n of names) setSecret(n, values[n])
    return names
  }
  const all = readJson(STORE, {})
  all[SERVICE] = { ...all[SERVICE], ...Object.fromEntries(names.map(n => [n, values[n]])) }
  saveStore(all)
  for (const n of names) touchMeta(SERVICE, n)
  return names
}
export const deleteSecret = name => removeValue(SERVICE, name)

/** Names of the keys of a service: the vaults' and the local ones not moved there. */
export function listSecrets(service = SERVICE) {
  return [...new Set(listItems().filter((i) => i.service === service).map((i) => i.name))].sort()
}

export function listLocalSecrets(service = SERVICE) {
  if (!MAC) return Object.keys(readJson(STORE, {})[service] ?? {}).sort()
  const dump = tryRun('security', ['dump-keychain']).out
  const names = new Set()
  let acct = null
  for (const line of dump.split('\n')) {
    const a = line.match(/"acct"<blob>="(.*)"/)
    if (a) acct = a[1]
    if (line.includes(`"svce"<blob>="${service}"`) && acct) names.add(acct)
  }
  return [...names].sort()
}
