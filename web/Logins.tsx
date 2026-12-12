// ⇧L (multiplayer): Connectors, my logins on the server, from any device, listed by state (Direction 1 of
// Settings › Passwords and Secrets): what needs me on top, then every connector that works, by name; each row names its
// access (a sign-in, or the key it uses as a link to Settings › Secrets with that key's level). Protected connectors keep
// their own group (the phone holds their sign-in). A login that broke shows the service's reason; "Sign in again" opens
// the provider's sign-in, which comes back to /oauth/cb/… and then to /?connectorLogin=…; a missing key is added right in
// the row (Add key). Keys themselves live on Settings › Secrets (docs/secrets.md). Also search and add a connector (/),
// remove one (× twice).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type KitSearchHit, type LoginConnector, type LoginGroup, type LoginSecret, type LoginsPage } from './api.ts';
import { ago } from './md.tsx';
import { I } from './icons.tsx';
import { CloseButton, Surface, keyAway } from './surface.tsx';
import { RowMenu, rowMenuOpen, type Item } from './RowMenu.tsx';
import { ConnectorCatalog, type KeyAsk, type RowNote } from './ConnectorCatalog.tsx';
import { CATALOG, byAgent, connectedAs, newName as addedName, type CatalogEntry } from './connectorCatalog.ts';
import { isTyping, inOverlay } from './typing.ts';
import { Notice, Dot, Badge, Button, IconButton, Kbd, SkeletonRows } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { t, uiLocale, useT } from './i18n.ts';
import { SecretLink } from './secretlink.tsx';

const STATE_TEXT: Record<LoginConnector['state'], string> = { ok: 'OK', error: 'Sign-in broken', expired: 'Sign-in expired', 'needs-login': 'Not signed in' };
const label = (s: Pick<LoginSecret, 'service' | 'name'>) => (s.service === 'taskdesk' ? s.name : `${s.service} / ${s.name}`);
const keyOf = (s: Pick<LoginSecret, 'service' | 'name'>) => `${s.service}/${s.name}`;
const when = (iso?: string) => (iso ? ago(Date.parse(iso)) : '');

/** The groups in their order, each with one line of what it is (the iPhone says the same). */
const GROUPS: { id: LoginGroup; title: string; about: string }[] = [
  { id: 'login', title: 'Browser logins', about: 'You signed in once in the browser; the server renews the login by itself. When one breaks: Sign in again.' }, // i18n-ignore: translated at render
  { id: 'key', title: 'API keys', about: 'Sign in with a key you made at the service. When it expires or was revoked: Replace, with a new one from the service.' }, // i18n-ignore: translated at render
  { id: 'account', title: 'Google and Microsoft accounts', about: "The connector keeps the account's sign-in on the server. When it runs out, an agent signs in again and sends you the link." }, // i18n-ignore: translated at render
  { id: 'protected', title: 'Protected', about: 'Private accounts. Their sign-in stays on your phone; every task asks you there first, with your fingerprint or face (phone app: Settings → Protected).' }, // i18n-ignore: translated at render
  { id: 'server', title: 'Without sign-in', about: 'Run on the server and need no login.' }, // i18n-ignore: translated at render
];
/** How a connector gets in, in the row (Settings › Connectors lists by state; the access names the way in). */
const ACCESS: Record<LoginGroup, string> = { login: 'Sign-in', key: 'Key', account: 'Account sign-in', protected: 'Protected · your phone', server: 'No sign-in' }; // i18n-ignore: translated at render
const LEVEL_TEXT: Record<string, string> = { free: 'Fills at once', approval: 'Asks you', never: 'Never for agents' }; // i18n-ignore: translated at render
const groupOf = (c: LoginConnector): LoginGroup => c.group ?? (c.kind === 'login' ? 'login' : c.kind === 'key' ? 'key' : 'server');
const keyName = (id: string) => id.replace(/^taskdesk\//, '');
/** A key a connector needs that is not stored yet: Replace stores it under that name. */
const missingSecret = (id: string): LoginSecret => {
  const i = id.indexOf('/');
  return { service: id.slice(0, i), name: id.slice(i + 1) };
};

function connectorSub(c: LoginConnector, secrets: LoginSecret[]): string {
  if (c.state === 'error') return c.error ? c.error.replace(/^[^:]*: /, '') : t('The last renewal failed');
  if (c.state === 'expired') return t('The token ran out and cannot renew itself');
  // A Google account signed in for at most N days (kit max-age): the server forgot the sign-in.
  if (c.state === 'needs-login' && c.maxAgeDays && c.expiresAt && Date.parse(c.expiresAt) <= Date.now()) return `${c.email ? `${c.email} · ` : ''}${t('sign-in ended after {n} days', { n: c.maxAgeDays })}`;
  if (c.state === 'needs-login') return t('No login on the server yet');
  switch (groupOf(c)) {
    case 'login':
      return c.refreshedAt ? t('Renews itself · renewed {when}', { when: when(c.refreshedAt) }) : t('Logged in · renews itself');
    case 'key':
      return (c.keys ?? []).length
        ? (c.keys ?? [])
            .map((k) => {
              // The row's key link names the key already: one key, only its state; several, each with its name.
              const one = (c.keys ?? []).length === 1;
              const s = secrets.find((x) => keyOf(x) === k);
              if (!s) return one ? t('Key missing') : `${keyName(k)}: ${t('missing')}`;
              const state = s.check && s.check.ok !== null ? `${s.check.ok ? t('works') : t('FAILED')} ${when(s.check.at)}` : '';
              return one ? (state ? state.charAt(0).toUpperCase() + state.slice(1) : t('Not checked yet')) : state ? `${keyName(k)} · ${state}` : keyName(k);
            })
            .join(', ')
        : t('Uses a key');
    case 'account':
      return `${c.email ?? t('Account on the server')}${c.expiresAt ? ` · ${t('signed in until {date}', { date: new Date(c.expiresAt).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short' }) })}` : ''}`;
    case 'protected':
      return `${c.email ? `${c.email} · ` : ''}${t('sign-in on your phone')}`;
    default:
      return c.kind === 'open' ? t('Works without a sign-in · Sign in is optional (menu)') : t('Runs on the server');
  }
}

/** The channel a sign-in window reports back on when it comes home (/?connectorLogin=…, App.tsx), then it closes. */
export const SIGNIN_CHANNEL = 'taskdesk-connector-login';
export const SIGNIN_POPUP = 'connectorPopup';
/** Is this page the sign-in window of `name`? Its mark (name and time) counts 15 minutes; a window closed by hand
 *  leaves one, and a later full-page sign-in must not take it for the window. */
export function popupFor(mark: string | null, name: string, now = Date.now()): boolean {
  try {
    const m = JSON.parse(mark ?? '') as { name?: string; at?: number };
    return m.name === name && typeof m.at === 'number' && now - m.at < 15 * 60_000;
  } catch {
    return false;
  }
}

/**
 * A small window for a sign-in, opened right at the click (browsers block one opened after a wait); the address
 * follows once the server has it. Null in the desktop app (it opens other sites in the default browser) or when blocked: then the
 * sign-in takes the whole page, as before.
 */
function openSignInWindow(): Window | null {
  if ((window as Window & { taskdeskApp?: unknown }).taskdeskApp) return null;
  const w = window.open('', 'td-connector-signin', 'popup,width=520,height=720');
  if (!w) return null;
  // No way back to this tab: the provider's page (from the connector's own metadata) must not be able to send it
  // elsewhere. The window reports back on SIGNIN_CHANNEL, not through the opener.
  w.opener = null;
  try {
    w.document.title = t('Signing in…');
    w.document.body.style.font = '14px system-ui, sans-serif';
    w.document.body.style.padding = '24px';
    w.document.body.textContent = t('Opening the sign-in…');
  } catch {
    // another origin already: fine
  }
  return w;
}

type SigninDone = { name?: string; ok?: boolean; error?: string };
/** The desktop app's loopback listener for a sign-in (electron/preload.cjs), when this page runs in it. */
type DesktopOAuth = {
  oauthCallbackStart?: (name: string) => Promise<{ redirect: string } | null>;
  oauthCallbackExpect?: (authorizeUrl: string) => Promise<boolean>;
  oauthCallbackCancel?: () => Promise<void>;
  onOAuthCallbackDone?: (cb: (r: SigninDone) => void) => () => void;
};
/** A connector added but not signed in yet that can sign in here: the catalog shows Connect (not Connected) for it,
 *  and Connect only starts its sign-in. */
const waitsForSignIn = (c: LoginConnector) => c.state === 'needs-login' && c.canLogin;
const desktopOAuth = () => (window as Window & { taskdeskApp?: DesktopOAuth }).taskdeskApp;

function secretSub(s: LoginSecret): string {
  const stored = s.updatedAt ? t('Stored {when}', { when: when(s.updatedAt) }) : t('Stored');
  if (s.checkable === false) return `${stored} · ${t('no check known for this kind of key')}`;
  if (!s.check) return `${stored} · ${t('not checked yet')}`;
  const c = s.check.ok === true ? t('works') : s.check.ok === false ? t('FAILED') : t('not checked');
  return `${stored} · ${t('check {when}', { when: when(s.check.at) })}: ${c}${s.check.detail && s.check.ok !== true ? ` (${s.check.detail})` : ''}`;
}

export function Logins({
  onClose,
  notice,
  onFolders,
  onAgent,
  onProtectedGoogleSetup,
}: {
  onClose: () => void;
  notice?: { ok: boolean; text: string } | null;
  onFolders?: () => void;
  /** Hands a service to a new Taskdesk task that connects it (a key, an own OAuth app, an account, or a failed try). */
  onAgent?: (e: CatalogEntry, failed?: string) => Promise<void>;
  /** Starts a Taskdesk task that creates the server's own Google iOS OAuth client for Protected Google. */
  onProtectedGoogleSetup?: (bundleId: string) => Promise<void>;
}) {
  const tr = useT();
  const [data, setData] = useState<LoginsPage | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState(notice ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const valueRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<KitSearchHit[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [keyAsk, setKeyAsk] = useState<(KeyAsk & { name: string }) | null>(null);
  const [rowNote, setRowNote] = useState<RowNote | null>(null);
  const [googleGuide, setGoogleGuide] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [copiedBundle, setCopiedBundle] = useState(false);

  const load = useCallback(() => {
    setError('');
    api.logins().then(setData).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const run = async (id: string, p: () => Promise<void>) => {
    setBusy(id);
    setError('');
    try {
      await p();
    } catch (e) {
      if (!(e as { quiet?: boolean }).quiet) setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // The catalog's search box: Enter searches every connector, or adds a pasted URL.
  const searchAll = (text: string) => {
    setQ(text);
    if (/^https?:\/\//i.test(text)) return void add(text);
    void run('search', () => api.kitSearch(text).then((r) => setHits(r.results)));
  };
  const add = (input: string) =>
    run(`add:${input}`, async () => {
      await api.kitAdd(input);
      setHits(null);
      setQ('');
      setData(await api.logins());
      setNote({ ok: true, text: tr('Added. Your sessions get it from their next turn; a key or sign-in it needs shows in its row.') });
    });
  // One click on a service of the list: the kit adds it, then what it still needs follows at once: the key field
  // (one key after the other) or the browser sign-in (it comes back here).
  const afterAdd = async (e: CatalogEntry, name: string, popup?: Window | null) => {
    const kc = (await api.kitConnectors()).connectors.find((c) => c.name === name);
    setData(await api.logins());
    // A key goes into the hidden field; a missing program (e.g. "uvx (…)") is only named.
    const key = kc?.waitsFor?.find((w) => /^[A-Z][A-Z0-9_]*$/.test(w));
    if (key) return (popup?.close(), setKeyAsk({ entry: e.id, key, name }));
    setKeyAsk(null);
    if (kc?.waitsFor?.length) {
      popup?.close();
      return setRowNote({ entry: e.id, ok: false, text: tr('{name} waits for: {what}.', { name: e.title, what: kc.waitsFor.join(', ') }), agent: agentFor(e, `it waits for ${kc.waitsFor.join(', ')}`) });
    }
    if (kc?.kind === 'login' && !kc.signedIn) return signIn(name, popup, e.id);
    popup?.close();
    setRowNote({ entry: e.id, ok: true, text: tr('{name} is connected. Your sessions get it from their next turn.', { name: e.title }) });
  };
  // A Connect that needs more than a click (a key, an own OAuth app, an account), or one that failed here: a task does it.
  const agentFor = (e: CatalogEntry, failed?: string) =>
    onAgent ? () => (setRowNote(null), void run(e.id, () => onAgent(e, failed))) : undefined;
  const connect = (e: CatalogEntry) => {
    setRowNote(null);
    if (onAgent && byAgent(e)) return void run(e.id, () => onAgent(e));
    const popup = e.how === 'login' ? openSignInWindow() : null;
    void run(e.id, async () => {
      try {
        // Added before but never signed in (the list shows Connect again): only the sign-in, no second add.
        const waiting = (data?.connectors ?? []).find((c) => waitsForSignIn(c) && connectedAs(e, [c.name]) === c.name);
        if (waiting) return void (await signIn(waiting.name, popup, e.id));
        const before = (data?.connectors ?? []).map((c) => c.name);
        const r = await api.kitAdd(e.add, e.id);
        const after = r.connectors.map((c) => c.name);
        const name = after.includes(e.id) ? e.id : (addedName(before, after) ?? connectedAs(e, after));
        if (!name) throw new Error(tr('{name} was added, but its name is not clear; it shows in the list below.', { name: e.title }));
        await afterAdd(e, name, popup);
      } catch (err) {
        popup?.close();
        const text = (err as Error).message || tr('It did not connect.');
        setRowNote({ entry: e.id, ok: false, text, agent: agentFor(e, text) });
        throw Object.assign(new Error(''), { quiet: true });
      }
    });
  };
  const saveCatalogKey = (value: string) => {
    const ask = keyAsk;
    if (!ask) return;
    const e = { id: ask.entry } as CatalogEntry;
    void run(ask.entry, async () => {
      await api.setKey(ask.key, value);
      const full = CATALOG.find((x) => x.id === e.id) ?? e;
      await afterAdd(full, ask.name);
    });
  };

  // Twice: the first click asks (the row says so), the second removes.
  const remove = (name: string) => {
    setRemoving(null);
    void run(`remove:${name}`, async () => {
      await api.kitRemove(name);
      setData(await api.logins());
      setNote({ ok: true, text: tr('{name} removed.', { name }) });
    });
  };
  const saveVaultGoogle = (clientId: string | null) =>
    void run('vault:google', async () => {
      const next = await api.setVaultClient('google', clientId);
      setData(next);
      setGoogleGuide(false);
      setGoogleClientId('');
      setNote({
        ok: true,
        text: clientId
          ? tr('Protected Google client saved. You can now add your Google account on your phone under Settings › Protected.')
          : tr('Protected Google client removed.'),
      });
    });
  const copyBundleId = (bundleId: string) => {
    void navigator.clipboard?.writeText(bundleId).then(() => {
      setCopiedBundle(true);
      setTimeout(() => setCopiedBundle(false), 1800);
    });
  };
  // A failed sign-in shows in its row (the page's error line is far above a long list: the click looked dead).
  const [rowError, setRowError] = useState<{ name: string; text: string } | null>(null);
  // The sign-in in a small window when there is one (it reports back on SIGNIN_CHANNEL and closes), else the whole
  // page goes there and comes back to /?connectorLogin=<name> (App opens Connectors again for it).
  // In the desktop app on a server's Taskdesk network the browser cannot open the server's name: the app listens on
  // 127.0.0.1 for the provider's answer itself (electron/oauthcallback.cjs) and reports on onOAuthCallbackDone.
  const signIn = async (name: string, popup?: Window | null, entry?: string) => {
    const app = desktopOAuth();
    const local = app?.oauthCallbackStart ? await app.oauthCallbackStart(name).catch(() => null) : null;
    let r: { url: string; expiresAt?: string; loopback?: boolean };
    try {
      r = await api.loginAgain(name, local?.redirect);
    } catch (e) {
      if (local) void app?.oauthCallbackCancel?.().catch(() => {});
      throw e;
    }
    // The server took its own sign-in address or its public name (or a Google account's own page): no answer comes to
    // the listener. The sign-in ends in the browser; this page reads the connectors again when the window gets focus.
    if (local && !r.loopback) {
      void app?.oauthCallbackCancel?.().catch(() => {});
      popup?.close();
      const text = tr('Sign in in your browser, then come back here: the list updates by itself.');
      if (entry) setRowNote({ entry, ok: true, text });
      else setNote({ ok: true, text: `${name}: ${text}` });
      window.open(r.url, '_blank', 'noopener');
      return;
    }
    if (local && r.loopback) {
      await app?.oauthCallbackExpect?.(r.url);
      popup?.close();
      const text = tr('Sign in in your browser; Taskdesk hears back by itself when you are done.');
      if (entry) setRowNote({ entry, ok: true, text });
      else setNote({ ok: true, text: `${name}: ${text}` });
      window.open(r.url, '_blank', 'noopener');
      return;
    }
    try {
      if (popup && !popup.closed) {
        localStorage.setItem(SIGNIN_POPUP, JSON.stringify({ name, at: Date.now() }));
        localStorage.removeItem('loginsReturn');
        popup.location.href = r.url;
        const text = tr('Sign in in the window that opened; it closes by itself when you are done.');
        if (entry) setRowNote({ entry, ok: true, text });
        else setNote({ ok: true, text: `${name}: ${text}` });
        return;
      }
      localStorage.setItem('loginsReturn', name);
      localStorage.removeItem(SIGNIN_POPUP);
    } catch {
      // storage blocked: it comes back to ⇧M instead
    }
    window.location.assign(r.url);
  };
  const loginAgain = (name: string) => {
    const popup = openSignInWindow();
    return run(`login:${name}`, () =>
      signIn(name, popup).then(
        () => setRowError(null),
        (e: Error) => {
          popup?.close();
          setRowError({ name, text: e.message.startsWith(`${name}: `) ? e.message.slice(name.length + 2) : e.message });
          throw Object.assign(new Error(''), { quiet: true });
        },
      ),
    );
  };
  // A sign-in window (or the desktop app's own listener) came home: say how it went, in the row of the service when
  // it was a Connect.
  useEffect(() => {
    const done = (data: SigninDone | null | undefined) => {
      const { name, ok, error: err } = data ?? {};
      if (!name) return;
      const entry = CATALOG.find((x) => x.id === name) ?? CATALOG.find((x) => connectedAs(x, [name]) === name);
      const text = ok ? tr('{name} is connected. Your sessions get it from their next turn.', { name: entry?.title ?? name }) : tr('The sign-in did not finish: {why}.', { why: err || tr('no answer') });
      if (entry) setRowNote({ entry: entry.id, ok: !!ok, text, ...(ok ? {} : { agent: agentFor(entry, text) }) });
      if (!ok) setRowError({ name, text: err || tr('The sign-in did not finish.') });
      setNote({ ok: !!ok, text: ok ? tr('{name}: signed in. Your sessions use it from their next turn.', { name }) : `${name}: ${err || tr('the sign-in did not finish.')}` });
      load();
    };
    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(SIGNIN_CHANNEL) : null;
    if (ch) ch.onmessage = (m: MessageEvent<SigninDone>) => done(m.data);
    const off = desktopOAuth()?.onOAuthCallbackDone?.(done);
    return () => {
      ch?.close();
      off?.();
    };
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  // A sign-in that ended in another browser (the server's own sign-in address): the new state shows on coming back.
  useEffect(() => {
    const again = () => load();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  // A real check, not only "the connector answers": the gateway's MCP handshake (for a browser login it reaches the
  // service with the token), then one request to the service with each key the connector uses, where a check is known.
  const checkConnector = (c: LoginConnector) =>
    run(`check:${c.name}`, async () => {
      const r = await api.checkLogin({ connector: c.name });
      let page = r;
      if (!r.result.ok) {
        setData(page);
        return setNote({ ok: false, text: `${c.name}: ${r.result.error ?? tr('the check failed')}` });
      }
      const keys = (c.keys ?? []).map((k) => page.secrets.find((x) => keyOf(x) === k)).filter((x): x is LoginSecret => !!x);
      const results: string[] = [];
      let ok = true;
      for (const s of keys) {
        // A key without a known check (an OAuth client id, a webhook secret) says nothing; leave it out.
        if (s.checkable === false) continue;
        const k = await api.checkLogin({ service: s.service, name: s.name });
        page = k;
        if (k.result.ok === false) ok = false;
        results.push((k.result.detail || (k.result.ok ? tr('{name} works', { name: s.name }) : tr('{name} not checked', { name: s.name }))).replace(/ accepted it$/, ' accepted the key').replace(/ refused it /, ' refused the key '));
      }
      setData(page);
      const g = groupOf(c);
      const what = results.length
        ? results.join('; ')
        : g === 'login'
          ? tr('the service accepted the sign-in')
          : g === 'account'
            ? tr('it starts; the account itself is only reached when an agent uses it')
            : keys.length
              ? tr('it starts; there is no check for its key')
              : tr('it starts');
      setNote({ ok, text: `${c.name}: ${what}.` });
    });
  const replace = (s: LoginSecret) => {
    if (!value) return;
    void run(`replace:${keyOf(s)}`, () =>
      api.replaceSecret(s.service, s.name, value).then((r) => {
        setData(r);
        setValue('');
        setReplacing(null);
        const c = r.result;
        setNote({ ok: c?.ok !== false, text: c?.ok === true ? tr('{name} replaced and checked: works.', { name: label(s) }) : c?.ok === false ? tr('{name} replaced, but the check failed: {why}', { name: label(s), why: String(c.detail) }) : tr('{name} replaced.', { name: label(s) }) });
      }),
    );
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (keyAway() || inOverlay(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (rowMenuOpen()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const t = document.activeElement as HTMLElement | null;
        if (replacing) setReplacing(null);
        else if (removing) setRemoving(null);
        else if (googleGuide) setGoogleGuide(false);
        else if (t && t.tagName === 'INPUT') t.blur();
        else onClose();
        return;
      }
      if (isTyping(e)) return;
      const key = (fn: () => void) => (e.preventDefault(), e.stopImmediatePropagation(), fn());
      if (e.key === 'r') key(load);
      else if (e.key === '/') key(() => searchRef.current?.focus());
      else if (e.key === 'f' && onFolders) key(onFolders);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [replacing, removing, googleGuide, onClose, load, onFolders]);

  // What the sidebar's "A connector needs you" counts (the server's broken list): on top, out of its own group.
  const brokenSecrets = new Set((data?.broken ?? []).filter((b) => b.kind === 'secret').map((b) => b.id.slice('secret:'.length)));
  const brokenNames = new Set((data?.broken ?? []).filter((b) => b.kind === 'connector').map((b) => b.name));
  const needsRows = (data?.connectors ?? []).filter((c) => brokenNames.has(c.name) || (c.keys ?? []).some((k) => brokenSecrets.has(k)));
  const needsYou = new Set(needsRows.map((c) => c.name));
  // A failed key no connector uses needs you on Settings › Secrets, not here (docs/secrets.md).
  const keyForm = (s: LoginSecret) => (
    <div className="mrow-form team-keyform">
      <Input
        ref={valueRef}
        className="plain"
        type="password"
        value={value}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), replace(s))}
        placeholder={tr('New value for {name}', { name: label(s) })}
        autoComplete="off"
        aria-label={tr('New value for {name}', { name: label(s) })}
      />
      <Button variant="ghost" size="sm" onClick={() => setReplacing(null)}>
        {tr('Cancel')}
      </Button>
      <Button variant="primary" size="sm" busy={busy === `replace:${keyOf(s)}`} disabled={!value || !!busy} onClick={() => replace(s)}>
        {busy === `replace:${keyOf(s)}` ? tr('Saving…') : tr('Save')} <Kbd>↵</Kbd>
      </Button>
    </div>
  );

  // One connector's row: its state, the one fix when it is broken, and the menu.
  const connectorRow = (page: LoginsPage, c: LoginConnector) => {
    const keys = c.keys ?? [];
    const g = { id: groupOf(c) };
    const bad = c.state !== 'ok' || page.broken.some((b) => b.id === `connector:${c.name}`) || keys.some((k) => brokenSecrets.has(k));
    const formFor = keys.find((k) => replacing === k);
    const keyLabel = (k: string) => (keys.length > 1 ? tr('Replace {name}', { name: keyName(k) }) : page.secrets.some((x) => keyOf(x) === k) ? tr('Replace key') : tr('Add key'));
    // Never signed in on the server: "Sign in", not "again" (a Google sign-in that ran out was there before).
    const signInLabel = c.kind === 'open' || (c.state === 'needs-login' && !(c.maxAgeDays && c.expiresAt)) ? tr('Sign in') : tr('Sign in again');
    // The one fix, right in the row, only when it is broken; the menu then leaves it out (no second button).
    const loginFix = bad && c.canLogin;
    const items: Item[] = [
      ...(g.id !== 'protected' ? [{ label: tr('Check'), run: () => void checkConnector(c) }] : []),
      ...(g.id === 'key' ? keys.map((k) => ({ label: keyLabel(k), run: () => (setReplacing(k), setValue('')) })) : []),
      ...(c.canLogin && !loginFix ? [{ label: signInLabel, run: () => void loginAgain(c.name) }] : []),
      { label: tr('Remove'), danger: true, confirm: tr('Click again to remove'), run: () => remove(c.name) },
    ];
    const fix = bad && (loginFix ? (
      <Button variant="primary" size="sm" busy={busy === `login:${c.name}`} disabled={!!busy} onClick={() => void loginAgain(c.name)} tip={tr("Opens the provider's sign-in; it comes back here")}>
        {busy === `login:${c.name}` ? tr('Opening…') : signInLabel}
      </Button>
    ) : g.id === 'key' && keys[0] ? (
      <Button variant="primary" size="sm" disabled={!!busy} onClick={() => (setReplacing(keys[0]), setValue(''))} tip={tr('A new key from the service; it is checked right away')}>
        {keyLabel(keys[0])}
      </Button>
    ) : null);
    const sub = connectorSub(c, page.secrets) + (c.errorAt ? ` · ${when(c.errorAt)}` : '');
    return (
      <div className="mrow" key={c.name}>
        <div className="mrow-main">
          <Dot tone={g.id === 'protected' ? 'ok' : bad ? 'bad' : 'ok'} />
          <span className="mrow-name" title={c.name}>{CATALOG.find((e) => e.id === c.name)?.title ?? c.name}</span>
          {c.state !== 'ok' && <Badge tone="bad">{tr(STATE_TEXT[c.state])}</Badge>}
          <span className="logins-access" data-tip={tr(GROUPS.find((x) => x.id === g.id)?.about ?? '')}>
            {g.id === 'key' && keys.length ? (
              keys.map((k) => {
                const lv = page.secrets.find((x) => keyOf(x) === k)?.level;
                return (
                  <span key={k} className="logins-key-link">
                    <SecretLink name={keyName(k)} service={k.split('/')[0]} />
                    {lv && <span className="muted small">{tr(LEVEL_TEXT[lv] ?? lv)}</span>}
                  </span>
                );
              })
            ) : (
              <span className="muted small">{tr(ACCESS[g.id])}</span>
            )}
          </span>
          <span className={`mrow-usage logins-desc ${bad ? 'bad' : ''}`} title={c.error ?? sub}>
            {busy === `check:${c.name}` ? <span className="td-shimmer-text">{tr('Checking…')}</span> : sub}
          </span>
          {!formFor && fix}
          <RowMenu label={c.name} items={items} />
        </div>
        {rowError?.name === c.name && <Notice tone="danger" inline>{rowError.text.charAt(0).toUpperCase() + rowError.text.slice(1)}</Notice>}
        {formFor && keyForm(page.secrets.find((x) => keyOf(x) === formFor) ?? missingSecret(formFor))}
      </div>
    );
  };

  return (
    <Surface onClose={() => !busy && onClose()} className="team-dialog logins-dialog">
      <div className="mpage-head">
        <h2>{tr('Connectors')}</h2>
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={load} tip={tr('Read again · R')}>
          <I.refresh /> {tr('Refresh')}
        </Button>
        {onFolders && (
          <Button variant="ghost" size="sm" onClick={onFolders} tip={tr('Which connectors the sessions in a folder get · F')}>
            {tr('Per folder')}
          </Button>
        )}
      </div>
      {hits && (
        <div className="mgroup">
          <div className="mgroup-head logins-found">
            <span>{tr('Found for “{q}”', { q: q.trim() })}</span>
            <IconButton size="sm" tip={tr('Close · esc')} label={tr('Close the results')} onClick={() => setHits(null)}>
              <I.close />
            </IconButton>
          </div>
          {hits.length === 0 && <div className="mrow muted">{tr("Nothing found. A connector's URL works too.")}</div>}
          {hits.slice(0, 8).map((h) => {
            const have = (data?.connectors ?? []).some((c) => c.name === h.id);
            return (
              <div className="mrow" key={h.id}>
                <div className="mrow-main">
                  <span className="mrow-name">{h.title || h.id}</span>
                  {h.trust && <Badge>{h.trust}</Badge>}
                  <span className="mrow-usage logins-desc" title={h.description}>
                    {h.description}
                  </span>
                  <Button size="sm" busy={busy === `add:${h.id}`} disabled={have || !!busy} onClick={() => void add(h.id)}>
                    {have ? tr('Added') : busy === `add:${h.id}` ? tr('Adding…') : <><I.plus /> {tr('Add')}</>}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {note && <Notice inline tone={note.ok ? 'neutral' : 'danger'}>{note.text}</Notice>}
      {error && <Notice tone="danger" inline>{error}</Notice>}
      {data?.signinAddress?.url && !data.signinAddress.reachedAt && (
        <Notice inline tone="neutral">
          {tr('Sign-ins come back to {url}, and nothing outside the server has reached it yet. If a sign-in ends on a page that does not load, open its port in the firewall in front of the server.', { url: data.signinAddress.url })}
        </Notice>
      )}
      {busy === 'search' && <div className="mrow muted">{tr('Searching all connectors…')}</div>}
      {data?.available && needsRows.length > 0 && (
        <div className="mgroup logins-needs" aria-label={tr('Needs you')}>
          <div className="mgroup-head" data-tip={tr("What does not work now: the sidebar's “A connector needs you” means these")}>
            {tr('Needs you')}
          </div>
          {needsRows.map((c) => connectorRow(data, c))}
        </div>
      )}
      {data && !data.available && (
        <div className="mgroup">
          <div className="mrow muted" data-tip={tr('Connectors are per person on a shared server')}>
            {tr("This Taskdesk uses the computer's own sign-ins.")}
          </div>
        </div>
      )}

      {/* Nothing to list after a failed load: no empty group headings. */}
      {(data ? data.available : !error) && (
        <>
          {!data && !error && (
            <div className="mgroup">
              <div className="mrow">
                <SkeletonRows rows={4} label={tr('Loading…')} />
              </div>
            </div>
          )}
          {data && data.connectors.some((c) => groupOf(c) !== 'protected' && !needsYou.has(c.name)) && (
            <div className="mgroup" aria-label={tr('Connected')}>
              <div className="mgroup-head" data-tip={tr('Every connector that works now, by name; each row says how it gets in')}>
                {tr('Connected')}
              </div>
              {data.connectors
                .filter((c) => groupOf(c) !== 'protected' && !needsYou.has(c.name))
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((c) => connectorRow(data, c))}
            </div>
          )}
          {data &&
            GROUPS.filter((g) => g.id === 'protected').map((g) => {
              const rows = data.connectors.filter((c) => groupOf(c) === g.id && !needsYou.has(c.name));
              const vc = g.id === 'protected' ? data.vaultClients : undefined;
              const needGoogleClient = !!vc && !vc.google.configured && vc.google.source !== 'off';
              const savedGoogleClient = !!vc && vc.canEdit && vc.google.source === 'saved' && !!vc.google.clientId;
              if (!rows.length && !needGoogleClient && !savedGoogleClient) return null;
              return (
                <div className="mgroup" key={g.id}>
                  <div className="mgroup-head" data-tip={tr(g.about)}>
                    {tr(g.title)}
                  </div>
                  {rows.map((c) => connectorRow(data, c))}
                  {needGoogleClient && vc && (
                    <div className="mrow">
                      {vc.canEdit ? (
                        <>
                          <div className="mrow-main">
                            <Dot tone="wait" />
                            <span className="mrow-name">{tr('Protected Google')}</span>
                            <span className="mrow-usage logins-desc">
                              {tr('Needs your own Google OAuth client on this server (takes effect at once)')}
                            </span>
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={!!busy}
                              onClick={() => setGoogleGuide((v) => !v)}
                            >
                              {googleGuide ? tr('Hide steps') : tr('Set up')}
                            </Button>
                            {onProtectedGoogleSetup && (
                              <Button
                                size="sm"
                                busy={busy === 'vault:agent'}
                                disabled={!!busy}
                                onClick={() => void run('vault:agent', () => onProtectedGoogleSetup(vc.google.bundleId))}
                                tip={tr('A Taskdesk task creates the Google OAuth client with you')}
                              >
                                {tr('Let an agent do it')}
                              </Button>
                            )}
                          </div>
                          {googleGuide && (
                            <div className="logins-guide">
                              <ol>
                                <li>
                                  {tr('Open')}{' '}
                                  <a href="https://console.cloud.google.com" target="_blank" rel="noreferrer">
                                    console.cloud.google.com
                                  </a>{' '}
                                  {tr('and create or pick a project.')}
                                </li>
                                <li>{tr('Enable the APIs you want: Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, Google Slides.')}</li>
                                <li>{tr('Under Google Auth Platform › Audience, pick External and add your Google account as a test user (or publish the app).')}</li>
                                <li>
                                  {tr('Under Clients › Create client, pick iOS and enter bundle ID')}{' '}
                                  <code>{vc.google.bundleId}</code>{' '}
                                  <Button variant="ghost" size="sm" onClick={() => copyBundleId(vc.google.bundleId)}>
                                    {copiedBundle ? tr('Copied') : tr('Copy')}
                                  </Button>
                                </li>
                              </ol>
                              <div className="mrow-form team-keyform">
                                <Input
                                  className="plain"
                                  value={googleClientId}
                                  onChange={(e) => setGoogleClientId(e.target.value)}
                                  onKeyDown={(e) => e.key === 'Enter' && googleClientId.trim() && (e.preventDefault(), saveVaultGoogle(googleClientId.trim()))}
                                  placeholder="123456789-abc.apps.googleusercontent.com" // i18n-ignore
                                  spellCheck={false}
                                  aria-label={tr('Google OAuth client ID')}
                                />
                                <Button variant="ghost" size="sm" onClick={() => setGoogleGuide(false)}>
                                  {tr('Cancel')}
                                </Button>
                                <Button
                                  variant="primary"
                                  size="sm"
                                  kbd="↵"
                                  busy={busy === 'vault:google'}
                                  disabled={!googleClientId.trim() || !!busy}
                                  onClick={() => saveVaultGoogle(googleClientId.trim())}
                                >
                                  {busy === 'vault:google' ? tr('Saving…') : tr('Save')}
                                </Button>
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="mrow-main muted">
                          {tr('Protected Google is not set up on this server yet. Ask an admin to add a Google OAuth client here.')}
                        </div>
                      )}
                    </div>
                  )}
                  {savedGoogleClient && vc && (
                    <div className="mrow">
                      <div className="mrow-main">
                        <Dot tone="ok" />
                        <span className="mrow-name">{tr('Protected Google client')}</span>
                        <span className="mrow-usage logins-desc mono" title={vc.google.clientId}>
                          {vc.google.clientId}
                        </span>
                        <RowMenu
                          label={tr('Protected Google client')}
                          items={[
                            {
                              label: tr('Change'),
                              run: () => {
                                setGoogleClientId(vc.google.clientId ?? '');
                                setGoogleGuide(true);
                              },
                            },
                            {
                              label: tr('Remove'),
                              danger: true,
                              confirm: tr('Click again to remove'),
                              run: () => saveVaultGoogle(null),
                            },
                          ]}
                        />
                      </div>
                      {googleGuide && (
                        <div className="mrow-form team-keyform">
                          <Input
                            className="plain"
                            value={googleClientId}
                            autoFocus
                            onChange={(e) => setGoogleClientId(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && googleClientId.trim() && (e.preventDefault(), saveVaultGoogle(googleClientId.trim()))}
                            placeholder="123456789-abc.apps.googleusercontent.com" // i18n-ignore
                            spellCheck={false}
                            aria-label={tr('Google OAuth client ID')}
                          />
                          <Button variant="ghost" size="sm" onClick={() => setGoogleGuide(false)}>
                            {tr('Cancel')}
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            kbd="↵"
                            busy={busy === 'vault:google'}
                            disabled={!googleClientId.trim() || !!busy}
                            onClick={() => saveVaultGoogle(googleClientId.trim())}
                          >
                            {busy === 'vault:google' ? tr('Saving…') : tr('Save')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

          <div className="mgroup">
            <div className="mrow">
              <div className="mrow-main">
                <span className="mrow-name">{tr('Keys and tokens')}</span>
                <span className="mrow-usage logins-desc" title={tr('Every key, also the ones agents use in scripts, is on Settings › Secrets: its level, what uses it, its check.')}>{tr('Every key, with its level and what uses it')}</span>
                <span className="mrow-fill" />
                <SecretLink label={tr('Open Secrets')} />
              </div>
            </div>
          </div>
        </>
      )}
      {/* Add a connector: below what is connected (the list by state first). */}
      {data?.available && (
        <ConnectorCatalog
          onSearchAll={searchAll}
          searchRef={searchRef}
          connected={data.connectors.filter((c) => !waitsForSignIn(c)).map((c) => c.name)}
          busy={busy && !busy.includes(':') && busy !== 'search' && busy !== 'new' ? busy : null}
          onConnect={(e) => void connect(e)}
          keyAsk={keyAsk}
          onKey={saveCatalogKey}
          onKeyCancel={() => setKeyAsk(null)}
          rowNote={rowNote}
        />
      )}
      <div className="dialog-bar">
        <span className="composer-hint">
          <span className="hint-item"><Kbd>/</Kbd> {tr('search')}</span>
          <span className="hint-item"><Kbd>R</Kbd> {tr('refresh')}</span>
          {onFolders && <span className="hint-item"><Kbd>F</Kbd> {tr('per folder')}</span>}
        </span>
        <CloseButton onClose={onClose} />
      </div>
    </Surface>
  );
}
