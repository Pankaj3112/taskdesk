import { ProviderEmailForm } from './ProviderEmail.tsx';
import { useAntigravitySignIn } from './AntigravitySignIn.tsx';
// ⇧A on a shared server: Models. The head (Refresh, Add provider · A), then one short card with the general options:
// the preferred model, how Automatic leans, and the priority of usage of the subscriptions (Your order or Most room
// left, with the subscriptions as logo chips in that order, dragged to change it, SubChips.tsx). Below, every vendor in
// one list (Claude accounts, Google, OpenAI, open source; vendors.ts): the ranked vendors first, in the order Automatic
// tries them, then the rest (`vendorOrder`), each a big title and one box of low rows. Each provider and account is a
// ProviderCard, the same card as on a computer (AccountSwitch): its status badge, plan, status line, one usage bar (the
// window that limits now, all windows in its tooltip) and ⋯ menu (order, cap, sharing, key, edit, remove). Add
// provider opens the wizard (ProviderWizard.tsx), Claude among the others.
import { I } from './icons.tsx';
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { record } from './undo.ts';
import { api, logoKey, signsIn, urlEditable, type Fallback, type Model, type ProviderKind, type ProviderStatus, type ProviderStub, type ProviderAccountGrant, type RouteMode, type TeamAccount, type Use } from './api.ts';
import { Skeleton } from './components/ui/skeleton.tsx';
import { OrderChoice, TopLabel, useSubscriptionOrder } from './SubscriptionOrder.tsx';
import { SubChips } from './SubChips.tsx';
import { roomOf } from './suborder.ts';
import { KIND_INFO, OneBar, claudeWins, resetText } from './dialogs.tsx';
import { SecretLink } from './secretlink.tsx';
import { ProviderCard } from './ProviderCard.tsx';
import { ProviderWizard } from './ProviderWizard.tsx';
import { mergeProvider } from './providerwizard.ts';
import { Logo } from './Logo.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { AUTO_PICK, isAutoPick, modelName, modelsUseRev, refreshModels, seedModels, setCachedUse, useModels } from './Models.tsx';
import { AddAccount, Sharing, typing, useKeys } from './Team.tsx';
import { amAdmin, moveInOrder, myId, personName, sortByRank } from './team.ts';
import { CloseButton, Embedded, Surface } from './surface.tsx';
import { rowMenuOpen, type Item } from './RowMenu.tsx';
import { t, useT } from './i18n.ts';
import { NO_PROVIDER, byVendor, providerGroups, providerLimit, providerWins, vendorOf, vendorOrder, type Section } from './vendors.ts';
import { Badge, Button, Chip, Dot, Notice, Segmented, Shimmer, Kbd } from "./ui.tsx";
import { SetTitle } from './Settings.tsx';
import { Input } from './components/ui/input.tsx';
import { Textarea } from './components/ui/textarea.tsx';
import { Checkbox } from './components/ui/checkbox.tsx';
import { Label } from './components/ui/label.tsx';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover.tsx';

/** Automatic's modes (server/modelroute.ts, RouteMode). */
const ROUTE_MODE_INFO: Record<RouteMode, { label: string; tip: string }> = {
  economy: { label: 'Economy', tip: 'More tasks on the fast model (Sonnet, the Codex default, Gemini Flash): only clearly hard work gets the strong one' }, // i18n-ignore: translated where shown
  balanced: { label: 'Balanced', tip: 'The fast model only when the router is sure the task is small; in doubt the strong one (Opus, the most capable GPT, Gemini Pro)' }, // i18n-ignore: translated where shown
  quality: { label: 'Quality', tip: 'Every task on the strong model (Opus, the most capable GPT, Gemini Pro)' }, // i18n-ignore: translated where shown
};

/** claude.ai's usage page: extra usage and, when the plan has them, free limit resets (no API has either). */
const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';
/** Opens it in the person's default browser (the desktop app hands window.open to the system). */

export const openClaudeUsage = () => void window.open(CLAUDE_USAGE_URL, '_blank', 'noreferrer');

/** Extra usage in words: "Extra usage: off", "Extra usage: $12.50 of $50.00 used", "Extra usage: on"; empty when not known. */
export function extraText(x: NonNullable<TeamAccount['usage']>['extra'] | undefined): string {
  if (!x) return '';
  if (!x.enabled) return t('Extra usage: off');
  if (x.usedMinor === null) return t('Extra usage: on');
  const money = (n: number) => {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: x.currency ?? 'USD' }).format(n / 100);
    } catch {
      return `$${(n / 100).toFixed(2)}`;
    }
  };
  return x.limitMinor !== null ? t('Extra usage: {used} of {limit} used', { used: money(x.usedMinor), limit: money(x.limitMinor) }) : t('Extra usage: {used} used', { used: money(x.usedMinor) });
}

/** The text of an account's usage cap, e.g. "5 h 80 % · week 90 %"; empty when it has none. */
const capText = (cap: TeamAccount['cap']) =>
  [cap?.fiveHour ? `5 h ${cap.fiveHour} %` : '', cap?.sevenDay ? t('week {pct} %', { pct: cap.sevenDay }) : ''].filter(Boolean).join(' · ');

/** The usage cap of a Claude account: up to how much of each window its tasks use; then they go on with the next account. */
function CapForm({ a, onSave, onCancel }: { a: TeamAccount; onSave: (cap: { fiveHour: number | null; sevenDay: number | null }) => void; onCancel: () => void }) {
  const tr = useT();
  const [five, setFive] = useState(a.cap?.fiveHour ? String(a.cap.fiveHour) : '');
  const [week, setWeek] = useState(a.cap?.sevenDay ? String(a.cap.sevenDay) : '');
  const num = (v: string) => (v.trim() ? Number(v) : null);
  const bad = (v: string) => !!v.trim() && !(/^\d{1,2}$/.test(v.trim()) && Number(v) >= 1);
  const invalid = bad(five) || bad(week);
  const save = () => !invalid && onSave({ fiveHour: num(five), sevenDay: num(week) });
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter') (e.preventDefault(), save());
    if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel());
  };
  return (
    <div className="mrow-form cap-form">
      <span className="muted small">{tr("Stop using this account at")}</span>
      <Label>
        <Input className="plain" inputMode="numeric" autoFocus value={five} onChange={(e) => setFive(e.target.value)} onKeyDown={keys} placeholder="–" aria-label={tr("5-hour cap in percent")} />
        {tr("% of 5 h")}
      </Label>
      <Label>
        <Input className="plain" inputMode="numeric" value={week} onChange={(e) => setWeek(e.target.value)} onKeyDown={keys} placeholder="–" aria-label={tr("Weekly cap in percent")} />
        {tr("% of the week")}
      </Label>
      <span className="mrow-fill" />
      <Button variant="ghost" size="sm" onClick={onCancel}>
        {tr("Cancel")}
      </Button>
      <Button variant="primary" size="sm" disabled={invalid} onClick={save} tip={tr("Empty: no cap, up to the limit")}>
        {tr("Save")}
      </Button>
    </div>
  );
}

function accountState(a: TeamAccount): { text: string; tone: '' | 'now' | 'bad' } | null {
  if (a.expired) return { text: t('Sign-in expired'), tone: 'bad' };
  if (!a.hasToken) return { text: t('No token'), tone: 'bad' };
  if (a.problem) return { text: t('Skipped'), tone: 'bad' };
  if (a.limitedUntil) return { text: t('Limited · {reset}', { reset: resetText(a.limitedUntil) }), tone: 'bad' };
  if (a.capped) return { text: a.capped.until ? t('At its cap · {reset}', { reset: resetText(a.capped.until) }) : t('At its cap'), tone: 'bad' };
  if (a.active) return { text: t('In use'), tone: 'now' };
  return null;
}

function providerState(p: ProviderStatus, limit: { resetsAt: number | null } | null): { text: string; tone: 'ok' | 'bad' } {
  if (!p.ready) return { text: t('Not ready'), tone: 'bad' };
  if (limit) return { text: limit.resetsAt ? t('Limited · {reset}', { reset: resetText(limit.resetsAt) }) : t('Limited'), tone: 'bad' };
  return { text: t('Ready'), tone: 'ok' };
}

/** Shimmer placeholder matching a ProviderCard inside `.mcards` while its subsection loads. */
function ProviderCardSkeleton({ count = 1, bar = true }: { count?: number; bar?: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="pcard pcard-skel" aria-hidden="true">
          <span className="pcard-pick static">
            <span className="acct-head">
              <Skeleton shape="circle" className="pcard-skel-logo" />
              <Skeleton className={i % 2 ? 'pcard-skel-name short' : 'pcard-skel-name'} />
              <Skeleton className="pcard-skel-badge" />
            </span>
            <Skeleton className={i % 2 ? 'pcard-skel-sub wide' : 'pcard-skel-sub'} />
            {bar && <Skeleton className="pcard-skel-bar" />}
          </span>
        </div>
      ))}
    </>
  );
}

/** Shimmer placeholder for a whole vendor section before `/api/providers?fast=1` returns. */
function VendorSectionSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="pcards pcards-skel" aria-hidden="true">
      <div className="acct-section pcards-vendor">
        <span className="pcards-chev">
          <I.chevronDown />
        </span>
        <Skeleton shape="circle" className="pcards-skel-logo" />
        <Skeleton className="pcards-skel-title" />
      </div>
      <div className="mcards">
        <ProviderCardSkeleton count={rows} />
      </div>
    </div>
  );
}

/** `onSignIn`: opens a provider's own sign-in (Codex: ChatGPT, Antigravity: Google) in the app's terminal; it runs as
 * the person on a shared server. */
export function ModelsPage({ onClose, onSaved, onSignIn }: { onClose: () => void; onSaved: (message: string) => void; onSignIn?: (label: string, call: () => Promise<{ terminalId: string }>) => void }) {
  const tr = useT();
  const cached = useModels();
  const [accounts, setAccounts] = useState<TeamAccount[] | null>(null);
  const [stubs, setStubs] = useState<ProviderStub[] | null>(() =>
    cached.loaded ? cached.providers.map((p) => ({ id: p.id, kind: p.kind, name: p.name, ...(p.agent ? { agent: p.agent } : {}) })) : null,
  );
  const [providers, setProviders] = useState<ProviderStatus[]>(() => cached.providers);
  const [loadedIds, setLoadedIds] = useState<Set<string>>(() => new Set(cached.providers.map((p) => p.id)));
  const [fastSubs, setFastSubs] = useState<string[] | undefined>(undefined);
  const [fastFallback, setFastFallback] = useState<Fallback | undefined>(undefined);
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [models, setModels] = useState<Model[]>(() => cached.models);
  const [use, setUse] = useState<Use>(() => cached.use);
  const [error, setError] = useState('');
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [providersLoading, setProvidersLoading] = useState(true);
  const loading = accountsLoading || providersLoading;
  const [checkingIds, setCheckingIds] = useState<string[]>([]);
  const loadSeq = useRef(0);
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const [sharing, setSharing] = useState<string | null>(null);
  const [capFor, setCapFor] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ again?: TeamAccount } | null>(null);
  const [addKind, setAddKind] = useState<ProviderKind | 'any' | null>(null);
  // The preferred model's picker: a Popover under its button (Radix keeps it on screen, closes it on Esc or a click outside).
  const [picker, setPicker] = useState(false);
  const uid = useId();
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState('');
  const [edit, setEdit] = useState<{ id: string; name: string; baseUrl: string; key: string; keyless: boolean; models: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<RouteMode>('balanced');
  // The vendor sections folded on this device (their title toggles them).
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('models-folded') ?? '[]');
    } catch {
      return [];
    }
  });
  const fold = (id: string) =>
    setFolded((l) => {
      const next = l.includes(id) ? l.filter((x) => x !== id) : [...l, id];
      localStorage.setItem('models-folded', JSON.stringify(next));
      return next;
    });
  const admin = amAdmin();
  const me = myId();

  const loadProviders = useCallback(() => {
    const seq = ++loadSeq.current;
    const rev = modelsUseRev();
    setProvidersLoading(true);
    const modelsReq = api.models().catch(() => null);
    api
      .providersFast()
      .then(async (fast) => {
        if (seq !== loadSeq.current) return;
        setStubs(fast.providers);
        setFastSubs(fast.subscriptions ?? []);
        setFastFallback(fast.fallback);
        if (fast.routeMode) setMode(fast.routeMode);
        if (rev === modelsUseRev()) setUse(fast.use);
        setMetaLoaded(true);

        const validIds = new Set(fast.providers.map((p) => p.id));
        setProviders((prev) => prev.filter((p) => validIds.has(p.id)));

        // Load each vendor's providers together so every subsection transitions from skeleton to real cards as one unit.
        const claudeStub = fast.providers.find((p) => p.id === 'claude');
        const vendorGroups = byVendor(fast.providers.filter((p) => p.id !== 'claude'));
        const collected = new Map<string, ProviderStatus>();

        const claudeTask = claudeStub
          ? api
              .providerStatus(claudeStub.id)
              .then((st) => {
                if (seq !== loadSeq.current) return;
                collected.set(st.id, st);
                setProviders((prev) => [...prev.filter((x) => x.id !== st.id), st]);
                setLoadedIds((prev) => new Set(prev).add(st.id));
              })
              .catch(() => {})
          : Promise.resolve();

        const vendorTasks = vendorGroups.map(({ providers: groupStubs }) =>
          Promise.all(groupStubs.map((p) => api.providerStatus(p.id)))
            .then((statuses) => {
              if (seq !== loadSeq.current) return;
              const ids = new Set(statuses.map((s) => s.id));
              for (const s of statuses) collected.set(s.id, s);
              setProviders((prev) => [...prev.filter((x) => !ids.has(x.id)), ...statuses]);
              setLoadedIds((prev) => {
                const next = new Set(prev);
                for (const s of statuses) next.add(s.id);
                return next;
              });
              setCheckingIds((prev) => prev.filter((id) => !ids.has(id)));
            })
            .catch((e) => {
              if (seq !== loadSeq.current) return;
              setError((e as Error).message);
            }),
        );

        await Promise.all([claudeTask, ...vendorTasks]);
        if (seq !== loadSeq.current) return;

        const orderedProviders = fast.providers.map((p) => collected.get(p.id)).filter((p): p is ProviderStatus => !!p);
        providersRef.current = orderedProviders;
        setCheckingIds([]);
        let fetchedModels = await modelsReq;
        if (seq !== loadSeq.current) return;
        const needAgyModels = orderedProviders.some((p) => p.kind === 'antigravity' && p.ready && !(fetchedModels ?? []).some((m) => m.provider === p.id && m.id));
        if (needAgyModels) {
          fetchedModels = await api.models().catch(() => fetchedModels);
          if (seq !== loadSeq.current) return;
        }
        if (fetchedModels) {
          modelsRef.current = fetchedModels;
          setModels(fetchedModels);
        }
        seedModels(fetchedModels ?? modelsRef.current, orderedProviders, fast.use, rev);
      })
      .catch(() => {
        return Promise.all([api.providers(), api.models()])
          .then(([r, m]) => {
            if (seq !== loadSeq.current) return;
            setStubs(r.providers.map((p) => ({ id: p.id, kind: p.kind, name: p.name, ...(p.agent ? { agent: p.agent } : {}) })));
            providersRef.current = r.providers;
            setProviders(r.providers);
            setLoadedIds(new Set(r.providers.map((p) => p.id)));
            setCheckingIds([]);
            setFastSubs(r.subscriptions ?? []);
            setFastFallback(r.fallback);
            modelsRef.current = m;
            setModels(m);
            if (rev === modelsUseRev()) setUse(r.use);
            setMetaLoaded(true);
            seedModels(m, r.providers, r.use, rev);
          })
          .catch((e) => {
            if (seq !== loadSeq.current) return;
            setCheckingIds([]);
            setError((e as Error).message);
          });
      })
      .finally(() => {
        if (seq === loadSeq.current) setProvidersLoading(false);
      });
  }, []);
  const load = useCallback(
    (refresh?: unknown) => {
      setAccountsLoading(true);
      api
        .teamAccounts(refresh === true)
        .then((a) => (setAccounts(a), setError('')))
        .catch((e) => setError((e as Error).message))
        .finally(() => setAccountsLoading(false));
      loadProviders();
    },
    [loadProviders],
  );
  useEffect(load, [load]);
  const pickMode = (m: RouteMode) => {
    if (m === mode) return;
    const was = mode;
    setMode(m);
    record(tr('Automatic: {mode}', { mode: tr(ROUTE_MODE_INFO[m].label) }), () => {
      setMode(was);
      return api.saveSettings({ routeMode: was });
    });
    api.saveSettings({ routeMode: m }).then(() => onSaved(tr('Automatic: {mode}.', { mode: tr(ROUTE_MODE_INFO[m].label) })), (e) => (setMode(was), fail(e)));
  };
  const usable = sortByRank((accounts ?? []).filter((a) => a.mayUse));
  const notShared = (accounts ?? []).filter((a) => !a.mayUse);
  const otherStubs = (stubs ?? providers).filter((p) => p.id !== 'claude');
  const providerById = new Map(providers.map((p) => [p.id, p]));
  // Room left on the account new tasks use (the one in use, else the first with room), for "Most room left".
  const inUse = usable.find((a) => a.active) ?? usable.find((a) => !a.limitedUntil && !a.problem) ?? null;
  const claudeRoom = inUse?.usage ? roomOf([inUse.usage.fiveHour, inUse.usage.sevenDay].filter((w): w is NonNullable<typeof w> => !!w)) : null;
  // Claude first among the vendors Automatic does not rank (vendors.ts); the Claude accounts only once there is one (or while loading).
  type Shown = Section & { list: ProviderStatus[]; stubs: ProviderStub[]; loading: boolean };
  const claudeLoading = accounts === null;
  const unordered: Shown[] = vendorOrder([
    ...(claudeLoading || (accounts ?? []).length > 0
      ? [{ id: 'claude' as const, label: 'Claude', ready: claudeLoading || usable.length > 0, list: [], stubs: [], loading: claudeLoading }]
      : []),
    ...byVendor(otherStubs).map(({ vendor, providers: vStubs }) => {
      const secLoading = vStubs.some((s) => !loadedIds.has(s.id));
      const list = vStubs.map((s) => providerById.get(s.id)).filter((p): p is ProviderStatus => !!p);
      return { id: vendor.id, label: tr(vendor.label), ready: secLoading ? true : list.some((p) => p.ready), list, stubs: vStubs, loading: secLoading };
    }),
  ]);
  const fail = (e: unknown) => setError((e as Error).message);
  // The vendors with a ready subscription first, in the order Automatic tries them (the chips on top), then the rest,
  // which run only when picked.
  const order = useSubscriptionOrder({ providers, claudeReady: usable.length > 0, rev: providers, claudeRoom, initialSubs: fastSubs, initialFallback: fastFallback, onSaved, onError: fail });
  const vendorOfSub = (id: string) => (id === 'claude' ? 'claude' : (() => { const p = (stubs ?? providers).find((x) => x.id === id); return p ? vendorOf(p.kind, p.agent) : null; })());
  const subsPending = !metaLoaded || claudeLoading || (fastSubs ?? []).some((id) => id !== 'claude' && !loadedIds.has(id));
  const ordered = !subsPending && order.ready.length > 1;
  const showOrderSkeleton = subsPending && (fastSubs?.length ?? 0) > 1;
  const orderIds = subsPending ? (fastSubs ?? []) : order.shown;
  const ranked: string[] = ordered || showOrderSkeleton ? [...new Set(orderIds.map(vendorOfSub))].filter((v): v is NonNullable<typeof v> => !!v && unordered.some((x) => x.id === v)) : [];
  const sections: Shown[] = [...ranked.map((v) => unordered.find((x) => x.id === v)!), ...unordered.filter((x) => !ranked.includes(x.id))];
  const current = use ?? cached.use;
  const providersChanged = () => (loadProviders(), void refreshModels());
  const reorder = (id: string, delta: number) => {
    const ids = moveInOrder(
      usable.map((a) => a.id),
      id,
      delta,
    );
    if (ids.join() === usable.map((a) => a.id).join()) return;
    const before = usable.map((a) => a.id);
    record(tr('Changed the order of the Claude accounts'), () => api.accountOrder(before).then(() => load()));
    setAccounts((all) => all && all.map((a) => (ids.includes(a.id) ? { ...a, rank: ids.indexOf(a.id) } : a)));
    api.accountOrder(ids).then(() => load(), fail);
  };
  const removeAccount = (a: TeamAccount) => {
    // Instant: the row goes at once; a failure reloads the list with the error.
    setAccounts((l) => l?.filter((x) => x.id !== a.id) ?? l);
    api.accountRemove(a.id).then(() => onSaved(tr('{name} removed.', { name: a.name })), fail).finally(() => load());
  };
  const removeProvider = (p: ProviderStatus) => {
    setProviders((l) => l.filter((x) => x.id !== p.id));
    setStubs((l) => l?.filter((x) => x.id !== p.id) ?? l);
    api.removeProvider(p.id).then(() => onSaved(tr('{name} removed.', { name: p.name })), fail).finally(providersChanged);
  };
  const pickDefault = (p: { provider: string; model: string }) => {
    setPicker(false);
    setUse(p);
    setCachedUse(p);
    api
      .use(p.provider, p.model)
      .then((r) => (void refreshModels(), onSaved(`${tr('New tasks run on {model}.', { model: modelName(models, providers, p) })}${r.resumed ? ` ${r.resumed > 1 ? tr('{n} waiting tasks go on.', { n: r.resumed }) : tr('{n} waiting task goes on.', { n: r.resumed })}` : ''}`)))
      .catch((e) => (void refreshModels(), fail(e)));
  };
  const saveKey = (p: ProviderStatus) => {
    if (!keyValue.trim() || busy) return;
    setBusy(true);
    api
      .setProviderKey(p.id, keyValue.trim())
      .then((st) => (setKeyFor(null), setKeyValue(''), st.ready ? onSaved(tr('{name}: key saved.', { name: st.name })) : setError(`${st.name}: ${st.status}`), providersChanged()))
      .catch(fail)
      .finally(() => setBusy(false));
  };
  const saveEdit = () => {
    if (!edit || busy) return;
    const p = providers.find((x) => x.id === edit.id);
    setBusy(true);
    api
      .updateProvider(edit.id, {
        name: edit.name.trim() || undefined,
        ...(p && urlEditable(p) ? { baseUrl: edit.baseUrl.trim() } : {}),
        // The key name only when it changed: the default one comes from the address and is not saved.
        ...(p?.kind === 'anthropic' ? { keyless: edit.keyless, ...(edit.keyless || edit.key.trim() === (p.key ?? '') ? {} : { key: edit.key.trim() }) } : {}),
        models: edit.models.split(/[\s,]+/).filter(Boolean),
      })
      .then(() => (setEdit(null), providersChanged()))
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const googleLogin = useAntigravitySignIn((provider) => {
    setCheckingIds((ids) => (ids.includes(provider.id) ? ids : [...ids, provider.id]));
    providersChanged();
  });
  useKeys((e) => {
    if (adding || addKind || emailFor || googleLogin.dialog) return false;
    // An open ⋯ menu takes its own Esc (RowMenu); the page stays.
    if (e.key === 'Escape' && rowMenuOpen()) return false;
    if (e.key === 'Escape') return (typing() ? (document.activeElement as HTMLElement).blur() : onClose(), true);
    if (typing()) return false;
    // A (and N, its old key for a provider) opens the add-provider wizard (Claude among the others).
    if (e.key === 'a' || e.key === 'n') return (setAddKind('any'), true);
    if (e.key === 'm') return (setPicker(true), true);
    if (e.key === 'o') return (order.toggle(), true);
    if (e.key === 'r') return (load(true), true);
    return false;
  });

  const saveCap = (a: TeamAccount, cap: { fiveHour: number | null; sevenDay: number | null }) => {
    setCapFor(null);
    api
      .accountCap(a.id, cap)
      .then((r) => {
        load();
        onSaved(r.cap ? tr('{name}: tasks stop using it at {cap}', { name: a.name, cap: capText(r.cap) }) : tr('{name}: no usage cap', { name: a.name }));
      }, fail);
  };

  const accountRow = (a: TeamAccount, pos: number) => {
    const canManage = admin || a.owner === me;
    const st = accountState(a);
    const extra = extraText(a.usage?.extra);
    const items: Item[] = [
      ...(pos >= 0 && usable.length > 1
        ? [
            { label: tr('Move up'), icon: '↑', disabled: pos === 0, run: () => reorder(a.id, -1) },
            { label: tr('Move down'), icon: '↓', disabled: pos === usable.length - 1, run: () => reorder(a.id, 1) },
          ]
        : []),
      ...(canManage && a.problem ? [{ label: tr('Check again'), run: () => api.accountCheck(a.id).then(() => load(), fail) }] : []),
      ...(canManage && (a.expired || !a.hasToken) ? [{ label: tr('Sign in again'), run: () => setAdding({ again: a }) }] : []),
      ...(canManage ? [{ label: a.cap ? tr('Usage cap ({cap})', { cap: capText(a.cap) }) : tr('Usage cap'), run: () => setCapFor((s) => (s === a.id ? null : a.id)) }] : []),
      ...(admin ? [{ label: tr('Sharing'), run: () => setSharing((s) => (s === a.id ? null : a.id)) }] : []),
      ...(canManage && a.hasToken ? [{ label: extra ? tr('Get more usage… ({extra})', { extra }) : tr('Get more usage…'), run: openClaudeUsage }] : []),
      ...(canManage ? [{ label: tr('Remove'), danger: true, confirm: tr('Click again to remove'), run: () => removeAccount(a) }] : []),
    ];
    return (
      <ProviderCard
        key={a.id}
        off={!a.mayUse}
        current={!!a.active}
        logo={<Logo kind="claude" />}
        name={a.name}
        badges={st ? <Badge tone={st.tone || undefined}>{st.text}</Badge> : a.mayUse ? <Badge tone="ok">{tr('Ready')}</Badge> : null}
        sub={[a.email !== a.name ? a.email : null, a.org, a.plan, a.cap ? tr('Usage cap ({cap})', { cap: capText(a.cap) }) : ''].filter(Boolean).join(' · ')}
        note={a.problem ?? (a.mayUse && !a.usage && a.hasToken ? tr('not checked yet') : undefined)}
        noteBad={!!a.problem}
        bars={a.mayUse && !a.problem && a.usage ? <OneBar wins={claudeWins(a.usage)} /> : undefined}
        items={items}
      >
        {capFor === a.id && <CapForm a={a} onCancel={() => setCapFor(null)} onSave={(cap) => saveCap(a, cap)} />}
        {admin && sharing === a.id && <Sharing a={a} onClose={() => setSharing(null)} onSaved={() => load()} onError={setError} onChange={(c) => setAccounts((l) => l?.map((x) => (x.id === a.id ? { ...x, ...c } : x)) ?? l)} />}
      </ProviderCard>
    );
  };

  const signIn = (p: ProviderStatus) => p.kind === 'antigravity' ? googleLogin.start(p) : onSignIn?.(p.signIn ? tr('{name}: sign in with {with}', { name: p.name, with: p.signIn }) : tr('{name}: sign in', { name: p.name }), () => api.providerLogin(p.id));

  const eligible = (g: ProviderAccountGrant) => g.owner === me || g.sharedWith.includes('*') || g.sharedWith.includes(me ?? '');
  const preferAccount = (p: ProviderStatus, grant: ProviderAccountGrant) => {
    const granted = p.accountGrants?.filter(eligible).map((g) => g.id) ?? [];
    const others = (p.accountOrder ?? []).filter((id) => id !== grant.id && granted.includes(id));
    api.providerAccountOrder(p.id, [grant.id, ...others]).then(loadProviders, fail);
  };
  const providerRow = (p: ProviderStatus) => {
    const kindLabel = KIND_INFO.find((k) => k.kind === p.kind)?.label;
    const editing = edit?.id === p.id;
    const groups = p.ready ? providerGroups(p.usage) : [];
    const limit = p.ready ? providerLimit(p) : null;
    const st = providerState(p, limit);
    // The providers are shared by everyone of a server: only an admin edits or removes one; each person's key is their own.
    const items: Item[] = [
      ...(admin && p.accountGrants?.length ? [{ label: tr('Sharing'), run: () => setSharing((id) => id === p.id ? null : p.id) }] : []),
      ...(!p.emailReported && !p.sharedFrom ? [{ label: tr('Account email'), run: () => setEmailFor(p.id) }] : []),
      // A provider with a sign-in of its own (Codex, Antigravity): sign in with the person's own subscription, no key.
      ...(onSignIn && p.loginCommand && signsIn(p) ? [{ label: p.ready ? tr('Sign in again') : p.signIn ? tr('Sign in with {with}', { with: p.signIn }) : tr('Sign in'), run: () => signIn(p) }] : []),
      ...(admin ? [{ label: tr('Edit'), run: () => setEdit({ id: p.id, name: p.name, baseUrl: p.baseUrl ?? '', key: p.key ?? '', keyless: !!p.keyless, models: p.models.join(' ') }) }] : []),
      ...(p.key ? [{ label: p.ready ? tr('Replace key') : tr('Enter key'), run: () => (setKeyFor(p.id), setKeyValue('')) }] : []),
      ...(admin ? [{ label: tr('Remove'), danger: true, confirm: tr('Click again to remove'), run: () => removeProvider(p) }] : []),
    ];
    const checking = !p.ready && checkingIds.includes(p.id);
    return (
      <ProviderCard
        key={p.id}
        current={use?.provider === p.id}
        logo={<Logo kind={logoKey(p)} />}
        name={p.name}
        badges={
          checking ? (
            <Badge>{tr('Checking…')}</Badge>
          ) : (
            <>
              <Badge tone={st.tone}>{st.text}</Badge>
              {groups.length > 1 && groups.filter((g) => g.limited).map((g) => <Badge key={g.group} tone="bad">{g.group} · {g.limitedUntil ? tr('Limited · {reset}', { reset: resetText(g.limitedUntil) }) : tr('Limited')}</Badge>)}
            </>
          )
        }
        sub={[p.email, p.name !== kindLabel && kindLabel ? tr(kindLabel) : ''].filter(Boolean).join(' · ')}
        note={checking ? <Shimmer>{tr('Sign-in complete. Checking your connection…')}</Shimmer> : !p.ready ? p.status : undefined}
        noteBad={!p.ready && !checking}
        bars={p.ready ? <OneBar wins={providerWins(p.usage)} /> : undefined}
        items={items}
      >
        {p.key && p.kind !== 'claude' && (
          <div className="pcard-secret">
            <SecretLink name={p.key} />
          </div>
        )}
        {p.accountGrants?.filter((g) => g.source !== me || sharing === p.id || (p.accountGrants?.length ?? 0) > 1).map((g) => {
          const showMeta = g.source !== me || (p.accountGrants?.length ?? 0) > 1;
          return (
            <div className="team-grant" key={g.id}>
              {showMeta && (
                <div className="team-grant-head">
                  <span className="team-grant-label">
                    {g.email || personName(g.source)} · {g.owner === 'company' ? tr('Company') : personName(g.owner)}
                    {g.source !== me && <span className="muted"> · {eligible(g) ? tr('Shared account') : tr('Private account')}</span>}
                  </span>
                  {p.accountGrants && p.accountGrants.length > 1 && eligible(g) &&
                    <Button size="sm" variant="ghost" disabled={p.accountOrder?.[0] === g.id} onClick={() => preferAccount(p, g)}>
                      {p.accountOrder?.[0] === g.id ? tr('First choice') : tr('Use first')}
                    </Button>}
                </div>
              )}
              {admin && sharing === p.id && <Sharing a={{ ...g, id: p.id }} onClose={() => setSharing(null)} onSaved={loadProviders} onError={setError}
                onChange={(change) => setProviders((list) => list.map((item) => item.id === p.id
                  ? { ...item, accountGrants: item.accountGrants?.map((grant) => grant.id === g.id ? { ...grant, ...change } : grant) } : item))}
                saveGrant={(change) => api.providerAccountSharing(p.id, g.id, change)} />}
            </div>
          );
        })}
        {emailFor === p.id && <ProviderEmailForm provider={p} onClose={() => setEmailFor(null)} onSaved={providersChanged} />}
        {keyFor === p.id && (
          <div className="mrow-form team-keyform">
            <Input
              className="plain"
              type="password"
              autoFocus
              value={keyValue}
              onChange={(e) => setKeyValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.preventDefault(), saveKey(p));
                if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setKeyFor(null));
              }}
              placeholder={tr('Your {name} key', { name: p.name })}
              autoComplete="off"
              aria-label={tr('Your key for {name}', { name: p.name })}
            />
            <Button variant="ghost" size="sm" onClick={() => setKeyFor(null)}>
              {tr('Cancel')}
            </Button>
            <Button variant="primary" size="sm" disabled={!keyValue.trim() || busy} onClick={() => saveKey(p)}>
              {tr('Save')}
            </Button>
          </div>
        )}
        {editing && (
          <div className="mrow-form models-edit">
            <Label htmlFor={`${uid}-name`}>
              {tr('Name')}
              <Input id={`${uid}-name`} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} spellCheck={false} />
            </Label>
            {urlEditable(p) && (
              <Label htmlFor={`${uid}-url`}>
                {tr('Address')}
                <Input id={`${uid}-url`} value={edit.baseUrl} onChange={(e) => setEdit({ ...edit, baseUrl: e.target.value })} placeholder="https://…" spellCheck={false} />
              </Label>
            )}
            {/* A custom endpoint's key name (issue #874): an address on the internet always gets one; Enter key then stores the key. */}
            {p.kind === 'anthropic' && !edit.keyless && (
              <Label htmlFor={`${uid}-key`}>
                {tr('Key name')}
                <Input id={`${uid}-key`} value={edit.key} onChange={(e) => setEdit({ ...edit, key: e.target.value.toUpperCase() })} placeholder="MY_GATEWAY_KEY" /* i18n-ignore */ spellCheck={false} />
              </Label>
            )}
            {p.kind === 'anthropic' && (
              <span className="models-check">
                <Checkbox id={`${uid}-keyless`} checked={edit.keyless} onCheckedChange={(c) => setEdit({ ...edit, keyless: c === true })} />
                <Label htmlFor={`${uid}-keyless`}>{tr('No key (keyless server)')}</Label>
              </span>
            )}
            <Label htmlFor={`${uid}-models`}>
              {tr('Models shown first in the model picker (space-separated)')}
              <Textarea id={`${uid}-models`} rows={3} value={edit.models} onChange={(e) => setEdit({ ...edit, models: e.target.value })} spellCheck={false} />
            </Label>
            <div className="mrow-actions">
              <Button variant="ghost" size="sm" onClick={() => setEdit(null)}>
                {tr('Cancel')}
              </Button>
              <Button variant="primary" size="sm" disabled={busy} onClick={saveEdit}>
                {tr('Save')}
              </Button>
            </div>
          </div>
        )}
      </ProviderCard>
    );
  };

  return (
    <Surface onClose={onClose} className="acct-dialog models-page pcards-page">
      {/* The head like T3 Code's provider settings: title and what the page does on the left, Refresh and the one
          primary action, Add provider (A), on the right; it wraps under the text on a narrow window. */}
      <SetTitle title={tr('AI models')}>
        <span className="pcards-head-acts">
          <Button variant="ghost" size="sm" busy={loading || providersLoading} icon={<I.refresh />} onClick={() => load(true)} tip={tr('Check the usage again · R')}>
            {tr('Refresh')}
          </Button>
          <Button variant="primary" size="sm" icon={<I.plus />} kbd="A" onClick={() => setAddKind('any')} tip={tr('Add an AI provider or agent · A')}>
            {tr('Add provider')}
          </Button>
        </span>
      </SetTitle>

      <div className="mtop">
        <div className="mtop-line">
          <TopLabel label={tr('Preferred AI model')} info={tr('The model new tasks start on. Automatic picks one for each task by how hard it looks. A model you pick in a task wins there.')} />
          <span className="mtop-ctl">
            {!metaLoaded && !current ? (
              <Skeleton shape="block" className="mtop-skel-ctl" />
            ) : (
              <Popover open={picker} onOpenChange={setPicker}>
                <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" className="models-select" tip={tr('Change the preferred model · M')}>
                  {current && (() => {
                    const prov = providers.find((p) => p.id === current.provider);
                    const kind = prov ? logoKey(prov) : cached.providerKind(current.provider);
                    return kind ? <Logo kind={kind} size={14} /> : null;
                  })()}
                  {current ? (models.length || providers.length ? modelName(models, providers, current) : cached.label(current)) : tr('Model')} <span className="muted">▾</span>
                </Button>
                </PopoverTrigger>
                <PopoverContent className="mpicker" collisionPadding={8}>
                  <ModelPicker className="pick" auto models={models} providers={providers.filter((p) => p.ready || p.id === 'claude')} current={current ?? AUTO_PICK} onClose={() => setPicker(false)} onPick={pickDefault} />
                </PopoverContent>
              </Popover>
            )}
          </span>
        </div>
        {isAutoPick(current) && (
          <div className="mtop-line">
            <TopLabel label={tr('Automatic leans to')} info={tr('How often Automatic takes the strong model. Economy saves usage, Quality runs every task on the strong model.')} />
            <span className="mtop-ctl">
              {!metaLoaded ? (
                <Skeleton shape="block" className="mtop-skel-seg" />
              ) : (
                <Segmented as="span" label={tr('Automatic leans to')} value={mode} onChange={pickMode} options={(Object.keys(ROUTE_MODE_INFO) as RouteMode[]).map((m) => ({ value: m, label: tr(ROUTE_MODE_INFO[m].label), tip: tr(ROUTE_MODE_INFO[m].tip) }))} />
              )}
            </span>
          </div>
        )}
        {(ordered || showOrderSkeleton) && (
          <div className="mtop-line">
            <TopLabel label={tr('Priority of usage of subscriptions')} info={order.auto ? tr('Automatic picks among these, and when one runs out the next takes over: the one with the most usage left (your order breaks ties). Pay-per-use providers and local models only run when you pick them.') : tr('Automatic picks among these, and when one runs out the next takes over: the first one in this order with room. Pay-per-use providers and local models only run when you pick them.')} />
            {showOrderSkeleton ? (
              <span className="mtop-ctl mtop-stack" role="status" aria-busy="true" aria-label={tr('Loading')}>
                <Skeleton shape="block" className="mtop-skel-order" />
                <div className="msubs-skel" aria-hidden="true">
                  {(fastSubs ?? []).map((id) => (
                    <Skeleton key={id} shape="block" className="mtop-skel-chip" />
                  ))}
                </div>
              </span>
            ) : (
              <span className="mtop-ctl mtop-stack td-enter">
                <OrderChoice value={order.fb.by} onChange={order.pick} />
                <SubChips ids={order.shown} auto={order.auto} providers={providers} room={order.roomFor} onOrder={order.reorder} />
              </span>
            )}
          </div>
        )}
      </div>

      {error && <Notice tone="danger" inline>{error}</Notice>}

      {!metaLoaded && accounts === null && !providers.length && !error && (
        <div className="mlist" role="status" aria-busy="true" aria-label={tr('Loading')}>
          <VendorSectionSkeleton rows={3} />
          <VendorSectionSkeleton rows={1} />
        </div>
      )}
      {sections.length > 0 && (metaLoaded || accounts !== null || providers.length > 0) && (
        <div className="mlist">
          {sections.map((sec) => {
            const claude = sec.id === 'claude';
            const shut = folded.includes(sec.id);
            const count = claude ? (accounts ?? []).length : sec.stubs.length || sec.list.length;
            const logoKind = claude ? 'claude' : logoKey(sec.list[0] ?? sec.stubs[0]);
            return (
              <div key={sec.id} className={`pcards ${shut ? 'folded' : ''}`}>
                <button /* design-lint: allow a section title that folds its section, like the To-dos lanes */ type="button" className="acct-section pcards-vendor" aria-expanded={!shut} aria-controls={`mcards-${sec.id}`} onClick={() => fold(sec.id)} data-tip={tr('Fold')}>
                  <span className="pcards-chev">
                    <I.chevronDown />
                  </span>
                  <Logo kind={logoKind} size={18} />
                  <span>
                    {sec.label}
                    {claude && !shut ? <span className="muted"> · {tr('tasks use the first account with room')}</span> : null}
                    {shut && !sec.loading ? <span className="muted"> · {count}</span> : null}
                  </span>
                </button>
                {!shut && (
                  sec.loading ? (
                    <div className="mcards" id={`mcards-${sec.id}`} role="status" aria-busy="true" aria-label={tr('Loading')}>
                      <ProviderCardSkeleton count={claude ? 3 : Math.max(1, sec.stubs.length)} />
                    </div>
                  ) : (
                    <div className="mcards td-enter" id={`mcards-${sec.id}`}>
                      {claude ? (
                        <>
                          {usable.map((a, i) => accountRow(a, i))}
                          {notShared.map((a) => accountRow(a, -1))}
                        </>
                      ) : (
                        sec.list.map(providerRow)
                      )}
                    </div>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}
      {accounts && metaLoaded && !sections.length && (
        <div className="pcard pcard-empty">
          <span className="acct-note">{tr(NO_PROVIDER)}</span>
          <Button variant="primary" size="sm" icon={<I.plus />} kbd="A" onClick={() => setAddKind('any')}>
            {tr('Add provider')}
          </Button>
        </div>
      )}
      {adding && (
        <AddAccount
          dialog
          again={adding.again}
          onCancel={() => setAdding(null)}
          onDone={(m) => {
            setAdding(null);
            onSaved(m);
            load();
          }}
        />
      )}


      {/* The wizard opens as its own dialog over the page, also inside Settings (not at the page's end). */}
      {googleLogin.dialog}
      {addKind && (
        <Embedded.Provider value={false}>
          <ProviderWizard
            initialKind={addKind === 'any' ? undefined : addKind}
            onClose={(result) => {
              setAddKind(null);
              if (result?.provider) {
                const updated = result.provider;
                setProviders((l) => mergeProvider(l, updated));
                if (result.checking && !updated.ready) {
                  setCheckingIds((ids) => (ids.includes(updated.id) ? ids : [...ids, updated.id]));
                }
              }
              providersChanged();
            }}
          />
        </Embedded.Provider>
      )}

      <div className="dialog-bar">
        <span className="composer-hint">
          <span className="hint-item"><Kbd>A</Kbd> {tr('add')}</span>
          <span className="hint-item"><Kbd>M</Kbd> {tr('default')}</span>
          <span className="hint-item"><Kbd>O</Kbd> {tr('next subscription')}</span>
          <span className="hint-item"><Kbd>J</Kbd><Kbd>K</Kbd> {tr('provider')}</span>
        </span>
        <span className="mrow-fill" />
        <CloseButton onClose={onClose} />
      </div>
    </Surface>
  );
}
