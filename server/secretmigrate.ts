// The one-time move of every key into the person's vaults (docs/secrets.md "The move"), run by the service itself at
// its start, for each person, without any list of exceptions: what was a key is a secret afterwards, under the same
// name, at "Fills at once" (agents used all of them at once before).
//
//   1. The kit gets its link to the vaults (kitlink.ts): the person's key into their kit's own store.
//   2. The kit's store (the Keychain on a Mac, secrets.json elsewhere; connector keys, "Other keys", provider keys
//      kept there, OAuth client ids and secrets): on a computer read here (the same user), on a shared server by the
//      person's own kit (`taskdesk secret migrate`, which sends them over its link).
//   3. On a shared server, the provider keys the server kept per person (tokenstore.ts providers/<person>/); on a
//      one-person server, the keys of its env file (TASKDESK_SECRET_<NAME>).
//   (Messenger bot tokens move when they are read first, channels.ts.)
//
// Every key on its own: one that fails never stops the rest, and the next start tries the failed ones again. A key
// the vaults have already stays as it is there; one deleted there stays deleted. The old copies are never written or
// deleted here; they are read only (secrets.ts oldSecret) until OLD_STORES_UNTIL.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';
import { isMultiplayer, listPeople, type Person } from './people.ts';
import { type ImportResult, LINK_NAME, importSecrets, kitKeyHash, kitLinkHash, linkValue, linksAllowed, newKitKey } from './kitlink.ts';
import { kitJson, kitText } from './kit.ts';
import { caps } from './mode.ts';
import { envSecrets } from './secrets.ts';
import { providerKeyNames, readProviderKey } from './tokenstore.ts';
import { keychainRead, keychainWrite, localValues, secretBackend } from '../kit/lib/secrets.mjs';
import { parseLink } from '../kit/lib/vaultlink.mjs';

export type MoveState = { at: number; done: boolean; added: number; kept: number; failed: { name: string; error: string }[]; error?: string };
const FILE = () => path.join(DATA_DIR, 'secrets-migration.json');
export function moveStates(): Record<string, MoveState> {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}
function saveState(person: string, st: MoveState) {
  const all = moveStates();
  all[person || '_single'] = st;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify(all), { mode: 0o600 });
}
export const moveStateOf = (person: string): MoveState | undefined => moveStates()[person || '_single'];

/** The kit's link on a computer or a one-person server (the kit's store is this user's): kept when it still holds
 *  the key whose hash is here, else a new key. */
export function ensureLocalLink(port: number): 'ok' | 'new' {
  const have = parseLink(keychainRead('taskdesk', LINK_NAME));
  if (have && kitKeyHash('') === kitLinkHash(have.key) && have.url === `http://127.0.0.1:${port}`) return 'ok';
  keychainWrite('taskdesk', LINK_NAME, linkValue(port, newKitKey('')));
  return 'new';
}

/** The same for a person of a shared server: their kit says its key's hash, and gets a new link when it differs. */
export async function ensurePersonLink(p: Pick<Person, 'id' | 'linuxUser'>, port: number, run = { text: kitText }): Promise<'ok' | 'new'> {
  const hash = (await run.text(p, ['secret', 'link', '--hash'])).trim();
  if (hash && hash === kitKeyHash(p.id)) return 'ok';
  const key = newKitKey(p.id);
  await run.text(p, ['secret', 'link', '--stdin'], { stdin: linkValue(port, key) });
  return 'new';
}

const tally = (results: ImportResult[], prev?: MoveState): MoveState => ({
  at: Date.now(),
  done: !results.some((r) => r.status === 'error'),
  added: (prev?.added ?? 0) + results.filter((r) => r.status === 'added').length,
  kept: results.filter((r) => r.status === 'kept').length,
  failed: results.filter((r) => r.status === 'error').map((r) => ({ name: r.service === 'taskdesk' ? r.name : `${r.service}/${r.name}`, error: r.error ?? 'failed' })),
});

/** Moves one person's keys (single user: person ''). Safe to run any number of times. */
export async function moveKeys(person: string, opts: { port: number; kit?: { json: typeof kitJson; text: typeof kitText }; who?: Pick<Person, 'id' | 'linuxUser'> } = { port: 5270 }): Promise<MoveState> {
  const prev = moveStateOf(person);
  try {
    let results: ImportResult[] = [];
    if (!isMultiplayer()) {
      ensureLocalLink(opts.port);
      results = importSecrets('', localValues(), secretBackend() === 'keychain' ? 'keychain' : 'kit');
      // A one-person server kept provider keys in its env file: they move too (the file is read only).
      if (!caps.keychain) results = [...results, ...importSecrets('', envSecrets(), 'server')];
    } else {
      const who = opts.who!;
      const kit = opts.kit ?? { json: kitJson, text: kitText };
      await ensurePersonLink(who, opts.port, { text: kit.text });
      const j = (await kit.json(who, ['secret', 'migrate'], { timeoutMs: 120_000 })) as { results?: ImportResult[] };
      results = Array.isArray(j?.results) ? j.results : [];
      const files = providerKeyNames(person).map((name) => ({ service: 'taskdesk', name, value: readProviderKey(person, name) })).filter((x) => x.value);
      results = [...results, ...importSecrets(person, files, 'server')];
    }
    const st = tally(results, prev);
    saveState(person, st);
    // Moved keys change what the connectors' state says (a key that was missing): read it again (the shared count).
    if (st.added && opts.who && !opts.kit) void import('./logins.ts').then((m) => m.refreshLogins(opts.who!, { notify: false })).catch(() => null);
    if (st.added || st.failed.length) console.log(`[secrets] ${person || 'single'}: moved ${st.added} key(s) into the vaults${st.failed.length ? `, ${st.failed.length} failed (next start tries again)` : ''}`);
    return st;
  } catch (e) {
    const st: MoveState = { at: Date.now(), done: false, added: prev?.added ?? 0, kept: prev?.kept ?? 0, failed: prev?.failed ?? [], error: (e as Error).message.slice(0, 300) };
    saveState(person, st);
    console.log(`[secrets] ${person || 'single'}: the move did not run (${st.error}); next start tries again`);
    return st;
  }
}

/** At the start: every person whose move is not done yet (and their kit link, which may have gone). */
export function startSecretMoves(port: number, delayMs = 20_000) {
  if (!linksAllowed(port) || process.env.TASKDESK_SECRETS_MOVE === 'off') return;
  const t = setTimeout(() => {
    void (async () => {
      if (!isMultiplayer()) {
        if (moveStateOf('')?.done) {
          try {
            ensureLocalLink(port);
          } catch (e) {
            console.log(`[secrets] kit link: ${(e as Error).message}`);
          }
        } else await moveKeys('', { port });
        return;
      }
      for (const p of listPeople()) {
        if (moveStateOf(p.id)?.done) await ensurePersonLink(p, port).catch((e) => console.log(`[secrets] ${p.id}: kit link: ${(e as Error).message}`));
        else await moveKeys(p.id, { port, who: p });
      }
    })();
  }, delayMs);
  t.unref?.();
}
