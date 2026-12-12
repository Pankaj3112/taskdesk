// Settings › Passwords, the top half: Taskdesk's own vaults (server/pwstore.ts, docs/passwords.md). Each vault has a
// level (fills at once / asks you on your phone / never for agents), its items (logins, cards, notes), an import from
// any common password manager's export file, and copying a connected vault in (once or kept in sync).
// Keys on this page: N new vault, I import a file, C set up this computer (or give the linked phone its vaults, or
// bind its key to the signed helper),
// / search the open vault, Esc closes the open item.
import { keyAway } from "./surface.tsx";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { api, type PwItem, type PwLevel, type PwPage, type PwPreview, type PwSecrets, type PwSplitSuggestion } from "./api.ts";
import { SetGroup, SetRow } from "./Settings.tsx";
import { Select, Notice, Segmented, Badge, Button, Kbd, SkeletonRows } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { Textarea } from "./components/ui/textarea.tsx";
import { Checkbox } from "./components/ui/checkbox.tsx";
import { Label } from "./components/ui/label.tsx";
import { SITE_LOGINS_EVENT } from "./Mac.tsx";
import { SecretLink } from "./secretlink.tsx";
import { PW_APPS, PwAppLogo, type PwApp } from "./pwapps.tsx";
import { isTyping, inOverlay } from "./typing.ts";
import { t, uiLocale, useT, useTN } from "./i18n.ts";

// English here; translated where it shows (tr(LEVEL[l].label)).
const LEVEL: Record<PwLevel, { label: string; tip: string }> = {
  // i18n-ignore: translated at render
  free: { label: "Fills at once", tip: "Agents use these logins without asking you. The key is on this server." },
  // i18n-ignore: translated at render
  approval: { label: "Asks you", tip: "Every use needs your approval on your phone or computer (face or fingerprint). The server cannot open it alone." },
  // i18n-ignore: translated at render
  never: { label: "Never for agents", tip: "Only you, on your own devices. Agents can save logins here but never use them." },
};
const RANK: Record<PwLevel, number> = { free: 0, approval: 1, never: 2 };

/** A file as base64 (for the import call). */
const base64Of = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error(t("The file could not be read.")));
    r.readAsDataURL(f);
  });

const typing = (e: KeyboardEvent) => isTyping(e);

/** ⌘K "New vault" / "Import passwords": opens Settings › Passwords and starts that action there. The page may mount
 *  only after the call, so the wish waits here until it does. */
const VAULT_ACTION = "taskdesk:vault-action";
let pendingAction: "new" | "import" | "computer" | null = null;
export function vaultAction(kind: "new" | "import" | "computer") {
  pendingAction = kind;
  window.dispatchEvent(new Event(VAULT_ACTION));
}

export function OwnVaults({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const [page, setPage] = useState<PwPage | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const load = useCallback(() => void api.passwords().then(setPage).catch(() => {}), []);
  useEffect(() => {
    load();
    window.addEventListener(SITE_LOGINS_EVENT, load);
    return () => window.removeEventListener(SITE_LOGINS_EVENT, load);
  }, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (keyAway()) return;
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "n" || e.key === "N") (e.preventDefault(), setCreating(true));
      else if (e.key === "i" || e.key === "I") (e.preventDefault(), setImporting(true));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  useEffect(() => {
    const take = () => {
      if (pendingAction === "new") setCreating(true);
      else if (pendingAction === "import") setImporting(true);
      pendingAction = null;
    };
    take();
    window.addEventListener(VAULT_ACTION, take);
    return () => window.removeEventListener(VAULT_ACTION, take);
  }, []);

  if (page === null)
    return (
      <SetGroup title={tr("Your vaults")}>
        <SkeletonRows rows={2} label={tr("Loading…")} className="set-skel" />
      </SetGroup>
    );
  if (!page.available) return null;
  // Vaults that hold only keys for programs are Settings › Secrets' (docs/secrets.md), not website logins.
  const keysOnly = (v: (typeof page.vaults)[number]) => (v.secrets ?? 0) > 0 && !v.logins && !v.cards && !v.notes && !v.passkeys;
  const vaults = page.vaults.filter((v) => !keysOnly(v));
  const keys = page.vaults.filter(keysOnly).reduce((n, v) => n + (v.secrets ?? 0), 0);
  // A device holds the keys of the vaults that ask you or never fill: the phone, this computer, or both.
  const devices = page.phone || !!page.computer;
  return (
    <>
      <SetGroup
        title={tr("Your vaults")}
        note={tr("Stored on this server, every password, code and card sealed to the vault's own key. The level decides who can open a vault: agents at once, only after your approval, or never.")}
        actions={
          <>
            <Button size="sm" disabled={!vaults.length} onClick={() => setImporting(true)} tip={tr("Import an export file of another password manager · I")}>
              {tr("Import")} <Kbd>I</Kbd>
            </Button>
            <Button variant="primary" size="sm" onClick={() => setCreating(true)} tip={tr("A new vault · N")}>
              {tr("New vault")} <Kbd>N</Kbd>
            </Button>
          </>
        }
      >
        {vaults.length === 0 && !creating && <SetRow label={tr("No vault yet")} sub={tr("Make one, then import your passwords")} />}
        {vaults.map((v) => (
          <div key={v.slug}>
            <SetRow
              label={v.name}
              tip={tr(LEVEL[v.level].tip)}
              sub={
                <>
                  {tr("{n} logins", { n: v.logins })}{v.cards ? ` · ${tr("{n} cards", { n: v.cards })}` : ""}{v.passkeys ? ` · ${tr("{n} passkeys", { n: v.passkeys })}` : ""}
                  {v.notes ? ` · ${tr("{n} notes", { n: v.notes })}` : ""}
                  {v.from?.sync && <span className="live-word"> · {tr("kept in sync")}</span>}
                </>
              }
            >
              <Badge tone={v.level === "free" ? "neutral" : "outline"}>{tr(LEVEL[v.level].label)}</Badge>
              <Button size="sm" onClick={() => setOpen(open === v.slug ? null : v.slug)} aria-expanded={open === v.slug}>
                {tr(open === v.slug ? "Close" : "Open")}
              </Button>
            </SetRow>
            {open === v.slug && <VaultView key={v.slug} vault={v} all={vaults} flash={flash} reload={load} onGone={() => setOpen(null)} phone={devices} />}
          </div>
        ))}
        {creating && <NewVault phone={devices} onDone={(slug) => (setCreating(false), slug && (load(), setOpen(slug)))} flash={flash} />}
        {importing && vaults.length > 0 && <ImportFile page={page} onClose={() => setImporting(false)} flash={flash} reload={load} />}
        {keys > 0 && (
          <SetRow label={tr("Keys for agents and programs")} sub={tr("{n} keys, on Settings › Secrets", { n: keys })}>
            <SecretLink label={tr("Open Secrets")} />
          </SetRow>
        )}
      </SetGroup>
      <Devices page={page} flash={flash} reload={load} />
      {page.connected.some((c) => c.tier === "free") && vaults.length > 0 && <CopyConnected page={page} flash={flash} reload={load} />}
    </>
  );
}

/** Your devices: the phone and this computer each hold the keys of the vaults that ask you, and each works alone.
 *  Linked (the pairing, Settings › Your computer on the phone), both show the same vaults and both approve. */
function Devices({ page, flash, reload }: { page: Extract<PwPage, { available: true }>; flash: (t: string) => void; reload: () => void }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const c = page.computer ?? null;
  const run = (p: Promise<unknown>, done: string) => {
    setBusy(true);
    setError("");
    p.then(() => (flash(done), reload()))
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };
  const setUp = () => run(api.computerSetUp(), tr("This computer is set up for your vaults."));
  const share = () => run(api.computerShare(), tr("Your phone has this computer's vaults now."));
  // A key of before (in the key file) swapped for one bound to the signed helper: only when no vault lives only here
  // (the new key cannot open the old key's copies; the phone gives its own again after a new pairing).
  const canBind = !!c && !c.bound && !!page.computerCanBind && !c.onlyHere;
  const bind = () => run(api.computerSetUp(true), tr("This computer's key is bound to Taskdesk's signed helper now."));
  // C: set up this computer, give the linked phone its vaults, or bind the key (also ⌘K "Set up this computer for passwords").
  const act = useRef<() => void>(() => {});
  act.current = () => (busy ? undefined : !c ? (page.computerCan ? setUp() : undefined) : c.linked && c.toShare > 0 ? share() : canBind ? bind() : undefined);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (keyAway() || typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "c" || e.key === "C") (e.preventDefault(), act.current());
    };
    const take = () => {
      if (pendingAction !== "computer") return;
      pendingAction = null;
      act.current();
    };
    take();
    window.addEventListener("keydown", k);
    window.addEventListener(VAULT_ACTION, take);
    return () => (window.removeEventListener("keydown", k), window.removeEventListener(VAULT_ACTION, take));
  }, []);
  return (
    <SetGroup title={tr("Your devices")} note={tr("Each device keeps its own key for the vaults that ask you, and works on its own. Link your phone with this computer and both show the same vaults and both approve.")}>
      <SetRow label={tr("Phone")} sub={page.phone ? tr("Set up: opens your vaults with Face ID and approves") : tr("Not set up: phone app › Settings › Protected › Website logins")}>
        <Badge tone={page.phone ? "neutral" : "outline"}>{tr(page.phone ? "Ready" : "Not set up")}</Badge>
      </SetRow>
      <SetRow
        label={tr("This computer")}
        sub={
          c
            ? [
                c.linked
                  ? tr("{host}, linked with your phone", { host: c.host })
                  : tr("{host}, on its own (link it on the phone: Settings › Your computer › Pair)", { host: c.host }),
                c.bound
                  ? tr("Key bound to Taskdesk's signed helper: its Touch ID approvals count on their own")
                  : page.computerCanBind
                    ? c.onlyHere
                      ? tr("Give your phone the vaults only this computer holds first, then bind the key")
                      : tr("Bind the key to Taskdesk's signed helper, so its Touch ID approvals count on their own")
                    : tr("Its Touch ID approvals count only with the Computer guard on (update Taskdesk there for the signed helper)"),
              ].join(" · ")
            : page.computerCan
              ? tr("Keeps the key in its Secure Enclave; approves with Touch ID")
              : tr("Connect this computer to Taskdesk first (⇧D), with Taskdesk up to date there")
        }
      >
        {c && c.linked && c.toShare > 0 && (
          <Button size="sm" kbd="C" disabled={busy} onClick={share} tip={tr("Give your phone the vaults only this computer holds (Touch ID there) · C")}>
            {tr("Give phone {n} vaults", { n: c.toShare })}
          </Button>
        )}
        {c && canBind && !(c.linked && c.toShare > 0) && (
          <Button size="sm" kbd="C" disabled={busy} onClick={bind} tip={tr("Make a new key bound to Taskdesk's signed helper (Touch ID); pair the phone again afterwards to link it · C")}>
            {tr("Bind key")}
          </Button>
        )}
        {c ? (
          <Badge>{tr("Ready")}</Badge>
        ) : (
          <Button variant="primary" size="sm" kbd="C" disabled={busy || !page.computerCan} onClick={setUp} tip={tr("Make this computer's key for your vaults (Secure Enclave) · C")}>
            {tr("Set up")}
          </Button>
        )}
      </SetRow>
      {error && <Notice tone="danger" inline>{error}</Notice>}
    </SetGroup>
  );
}

function NewVault({ phone, onDone, flash }: { phone: boolean; onDone: (slug?: string) => void; flash: (t: string) => void }) {
  const tr = useT();
  const [name, setName] = useState("");
  const [level, setLevel] = useState<PwLevel>(phone ? "approval" : "free");
  const [error, setError] = useState("");
  const make = () =>
    api
      .passwordVault(name.trim(), level)
      .then((r) => (flash(tr("{name} made.", { name: r.vault.name })), onDone(r.vault.slug)))
      .catch((e) => setError((e as Error).message));
  return (
    <div className="pw-form">
      <Input autoFocus className="plain" placeholder={tr("Vault name, e.g. Work")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => (e.key === "Enter" ? make() : e.key === "Escape" ? onDone() : undefined)} aria-label={tr("Vault name")} />
      <LevelPick value={level} onChange={setLevel} phone={phone} />
      {!phone && <div className="muted small">{tr("“Asks you” and “Never for agents” need a device that holds their key: set up this computer above, or the phone app (Settings › Protected).")}</div>}
      <div className="pw-actions">
        <Button variant="ghost" size="sm" onClick={() => onDone()}>
          {tr("Cancel")} <Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="sm" disabled={!name.trim()} onClick={make}>
          {tr("Make vault")} <Kbd>↵</Kbd>
        </Button>
      </div>
      {error && <Notice tone="danger" inline>{error}</Notice>}
    </div>
  );
}

/** A new name for a vault. Its slug stays (server/pwstore.ts renameVault), so nothing else changes. */
function RenameVault({ vault, onDone }: { vault: { slug: string; name: string }; onDone: (flash?: string) => void }) {
  const tr = useT();
  const [name, setName] = useState(vault.name);
  const [error, setError] = useState("");
  const save = () => {
    const n = name.trim();
    if (!n || n === vault.name) return onDone();
    api
      .passwordRename(vault.slug, n)
      .then((r) => onDone(tr("{old} is now {name}.", { old: vault.name, name: r.vault.name })))
      .catch((e) => setError((e as Error).message));
  };
  return (
    <div className="pw-form">
      <Input autoFocus className="plain" value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => (e.key === "Enter" ? save() : e.key === "Escape" ? (e.stopPropagation(), onDone()) : undefined)} aria-label={tr("New vault name")} />
      <div className="pw-actions">
        <span className="muted small">{tr("Agents and your phone keep using it under its id {id}.", { id: vault.slug })}</span>
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={() => onDone()}>
          {tr("Cancel")} <Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="sm" disabled={!name.trim() || name.trim() === vault.name} onClick={save}>
          {tr("Rename")} <Kbd>↵</Kbd>
        </Button>
      </div>
      {error && <Notice tone="danger" inline>{error}</Notice>}
    </div>
  );
}

function LevelPick({ value, onChange, phone, min }: { value: PwLevel; onChange: (l: PwLevel) => void; phone: boolean; min?: PwLevel }) {
  const tr = useT();
  return (
    <Segmented
      label={tr("Level")}
      value={value}
      onChange={onChange}
      options={(Object.keys(LEVEL) as PwLevel[]).map((l) => ({
        value: l,
        label: tr(LEVEL[l].label),
        disabled: (l !== "free" && !phone) || (min !== undefined && RANK[l] < RANK[min]),
        tip: tr(min !== undefined && RANK[l] < RANK[min] ? "Less protection: only in the phone app, which holds the key" : LEVEL[l].tip),
      }))}
    />
  );
}

type Vault = Extract<PwPage, { available: true }>["vaults"][number];

function VaultView({ vault, all, flash, reload, onGone, phone }: { vault: Vault; all: Vault[]; flash: (t: string) => void; reload: () => void; onGone: () => void; phone: boolean }) {
  const tr = useT();
  const [items, setItems] = useState<PwItem[] | null>(null);
  const [suggestions, setSuggestions] = useState<PwSplitSuggestion[]>([]);
  const [splitting, setSplitting] = useState(false);
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<PwItem | "new" | null>(null);
  const [archive, setArchive] = useState(false);
  const [drop, setDrop] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const search = useRef<HTMLInputElement | null>(null);
  const load = useCallback(
    () =>
      void api
        .passwordItems(vault.slug)
        .then((r) => {
          setItems(r.items);
          setSuggestions(r.suggestions ?? []);
        })
        .catch((e) => flash((e as Error).message)),
    [vault.slug, flash],
  );
  useEffect(load, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (keyAway()) return;
      if (e.key === "/" && !typing(e)) (e.preventDefault(), search.current?.focus());
      else if ((e.key === "r" || e.key === "R") && !typing(e) && !e.metaKey && !e.ctrlKey && !e.altKey) (e.preventDefault(), setRenaming(true));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const after = () => (load(), reload());
  const level = (l: PwLevel) =>
    api
      .passwordLevel(vault.slug, l)
      .then(() => (flash(`${vault.name}: ${tr(LEVEL[l].label)}.`), reload()))
      .catch((e) => flash((e as Error).message));
  const del = () => {
    if (!drop) return setDrop(true);
    api
      .passwordDeleteVault(vault.slug)
      .then(() => (flash(tr("{name} deleted.", { name: vault.name })), onGone(), reload()))
      .catch((e) => flash((e as Error).message));
  };
  const needle = q.trim().toLowerCase();
  const shown = (items ?? []).filter((i) => i.archived === archive && (!needle || `${i.title} ${i.hosts.join(" ")} ${i.user ?? ""} ${i.folder ?? ""}`.toLowerCase().includes(needle)));
  const archived = (items ?? []).filter((i) => i.archived).length;
  return (
    <div className="pw-vault">
      <div className="pw-actions">
        <LevelPick value={vault.level} onChange={level} phone={phone} min={vault.level} />
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={() => setRenaming(true)} tip={tr("A new name; agents, login_fill and your phone keep using the vault · R")}>
          {tr("Rename")} <Kbd>R</Kbd>
        </Button>
        <Button variant={drop ? "danger" : "ghost"} size="sm" onClick={del} onBlur={() => setDrop(false)}>
          {tr(drop ? "Click again: delete the vault and every item" : "Delete vault")}
        </Button>
      </div>
      {renaming && <RenameVault vault={vault} onDone={(done) => (setRenaming(false), done && (flash(done), reload()))} />}
      {vault.level === "free" && suggestions.length > 0 && !splitting && (
        <div className="pw-actions">
          <span className="small muted">{tr("{n} items look like banking, shopping or cards.", { n: suggestions.length })}</span>
          <span className="mrow-fill" />
          <Button size="sm" onClick={() => setSplitting(true)}>
            {tr("Move to a protected vault…")}
          </Button>
        </div>
      )}
      {splitting && suggestions.length > 0 && (
        <GuidedSplit
          fromSlug={vault.slug}
          fromName={vault.name}
          suggestions={suggestions}
          vaults={all}
          phone={phone}
          flash={flash}
          onDone={(moved) => {
            setSplitting(false);
            if (moved) after();
          }}
        />
      )}
      <div className="pw-actions">
        <Input ref={search} className="plain" placeholder={tr("Search title, site, username · /")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr("Search")} />
        <Button size="sm" onClick={() => setEdit("new")} tip={tr("Add a login, card or note")}>
          {tr("Add item")}
        </Button>
        {archived > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setArchive(!archive)}>
            {archive ? tr("Back to the items") : tr("Archive ({n})", { n: archived })}
          </Button>
        )}
      </div>
      {edit && <ItemEditor vault={vault} item={edit === "new" ? null : edit} all={all} onClose={(changed) => (setEdit(null), changed && after())} flash={flash} />}
      {items === null ? (
        <SkeletonRows rows={2} label={tr("Loading…")} />
      ) : shown.length === 0 ? (
        <div className="muted small">{tr(needle ? "Nothing matches." : archive ? "The archive is empty." : "No items yet. Add one, or import an export file (I).")}</div>
      ) : (
        <table className="pw-items">
          <tbody>
            {shown.slice(0, 500).map((i) => (
              <tr key={i.id} onClick={() => setEdit(i)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setEdit(i)}>
                <td>{i.title}</td>
                <td className="muted">{i.kind === "card" ? `•••• ${i.last4 ?? ""}${i.exp ? ` · ${i.exp}` : ""}` : i.kind === "note" ? tr("Note") : i.kind === "passkey" ? `${tr("Passkey")} · ${i.hosts[0] ?? ""}` : (i.hosts[0] ?? "")}</td>
                <td className="muted">{i.user ?? (i.has.includes("username") ? "••••" : "")}</td>
                <td className="muted">{i.folder ?? ""}</td>
                <td className="pw-code-cell">{i.has.includes("otp") && <RowCode vault={vault} item={i} flash={flash} />}</td>
                {archive && (
                  <td>
                    <Button variant="ghost" size="sm"
                      onClick={(e) => (e.stopPropagation(), void api.passwordRestoreItem(vault.slug, i.id).then(after))}
                    >
                      {tr("Restore")}
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {shown.length > 500 && <div className="muted small">{tr("Showing 500 of {n}: search to find the rest.", { n: shown.length })}</div>}
    </div>
  );
}

/** The current one-time code of a login (free vaults: the server computes it, the secret never comes here). It asks
 *  again when the code runs out; a click copies it. `big` in the editor, the small chip in the list. */
function OtpCode({ vault, item, big, flash }: { vault: Vault; item: PwItem; big?: boolean; flash: (t: string) => void }) {
  const tr = useT();
  const [c, setC] = useState<{ code: string; until: number; period: number } | null>(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let stop = false;
    let timer = 0;
    const get = () =>
      api
        .passwordCode(vault.slug, item.id)
        .then((r) => {
          if (stop) return;
          setC({ code: r.code, until: Date.now() + r.left * 1000, period: r.period });
          timer = window.setTimeout(get, r.left * 1000 + 150);
        })
        .catch((e) => !stop && setErr((e as Error).message));
    get();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => ((stop = true), clearTimeout(timer), clearInterval(tick));
  }, [vault.slug, item.id]);
  if (err) return <span className="muted small">{err}</span>;
  const left = c ? Math.max(0, Math.ceil((c.until - now) / 1000)) : 0;
  const shown = c ? `${c.code.slice(0, Math.ceil(c.code.length / 2))} ${c.code.slice(Math.ceil(c.code.length / 2))}` : "••• •••";
  return (
    <Button
      size="sm"
      className={`pw-code${big ? " big" : ""}${c && left <= 5 ? " ending" : ""}`}
      onClick={(e) => (e.stopPropagation(), c && void navigator.clipboard.writeText(c.code).then(() => flash(tr("Code copied."))))}
      tip={tr("The current one-time code · click to copy")}
      aria-label={c ? tr("One-time code {code}, {n} seconds left", { code: c.code, n: left }) : tr("Loading the one-time code")}
    >
      <span className="pw-code-digits">{shown}</span>
      {c && <span className="pw-code-left">{left}s</span>}
    </Button>
  );
}

/** A secret a vault keeps that is not shown right now (a click on Show, or the phone app, opens it). */
const SAVED = "••••••••••";

/** The list's code column: dots until clicked (no request per row), then the live code. Vaults that ask show the
 *  dots only: their codes open in the phone app. */
function RowCode({ vault, item, flash }: { vault: Vault; item: PwItem; flash: (t: string) => void }) {
  const tr = useT();
  const [on, setOn] = useState(false);
  if (on) return <OtpCode vault={vault} item={item} flash={flash} />;
  const free = vault.level === "free";
  return (
    <Button
      size="sm"
      className="pw-code"
      onClick={(e) => (e.stopPropagation(), free && setOn(true))}
      tip={tr(free ? "Show the current one-time code" : "This login has a one-time code: shown in the phone app")}
      aria-label={tr("Show the one-time code")}
    >
      <span className="pw-code-digits">••• •••</span>
    </Button>
  );
}

function ItemEditor({ vault, item, all, onClose, flash }: { vault: Vault; item: PwItem | null; all: Vault[]; onClose: (changed: boolean) => void; flash: (t: string) => void }) {
  const tr = useT();
  const [kind, setKind] = useState<PwItem["kind"]>(item?.kind ?? "login");
  const [v, setV] = useState<Record<string, string>>({ title: item?.title ?? "", url: item?.urls.join(" ") ?? "", folder: item?.folder ?? "", username: item?.user ?? "" });
  const [secrets, setSecrets] = useState<PwSecrets | null>(null);
  const [error, setError] = useState("");
  const [drop, setDrop] = useState(false);
  const free = vault.level === "free";
  useEffect(() => {
    const k = (e: KeyboardEvent) => !keyAway() && !inOverlay(e) && e.key === "Escape" && onClose(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const set = (k: string, x: string) => setV({ ...v, [k]: x });
  const reveal = () =>
    item &&
    api
      .passwordReveal(vault.slug, item.id)
      .then((r) => {
        setSecrets(r.secrets);
        const c = r.secrets.card;
        setV({ ...v, username: r.secrets.username ?? "", password: r.secrets.password ?? "", otp: r.secrets.otp ?? "", notes: r.secrets.notes ?? "", ...(c ? { number: c.number, name: c.name ?? "", exp: c.expMonth && c.expYear ? `${c.expMonth}/${c.expYear}` : "", cvc: c.cvc ?? "", zip: c.zip ?? "" } : {}) });
      })
      .catch((e) => setError((e as Error).message));
  const save = () => {
    // Only what was typed (or shown and kept): an empty secret field of a protected vault stays as it is.
    const body: Record<string, unknown> = { ...(item ? { id: item.id } : {}), kind, title: v.title, urls: v.url, folder: v.folder };
    // A passkey keeps its site (the relying party) and its key; only the title, the notes and the folder change here.
    if (kind === "passkey") {
      delete body.urls;
      if (v.notes !== undefined) body.notes = v.notes;
      api.passwordItem(vault.slug, body).then(() => onClose(true)).catch((e) => setError((e as Error).message));
      return;
    }
    for (const f of ["username", "password", "otp", "notes"]) if (v[f] !== undefined && (v[f] !== "" || secrets || !item)) body[f] = v[f];
    if (!item && kind === "login" && v.username === "") delete body.username;
    if (kind === "card" && v.number) {
      const [m, y] = (v.exp ?? "").split("/");
      body.card = { number: v.number, name: v.name, expMonth: m, expYear: y, cvc: v.cvc, zip: v.zip };
    }
    api
      .passwordItem(vault.slug, body)
      .then(() => onClose(true))
      .catch((e) => setError((e as Error).message));
  };
  const remove = () => {
    if (!item) return;
    if (!drop) return setDrop(true);
    api.passwordDeleteItem(vault.slug, item.id, !item.archived).then(() => (flash(item.archived ? tr("{name} deleted.", { name: item.title }) : tr("{name} is in the archive.", { name: item.title })), onClose(true)));
  };
  const move = (to: string) =>
    item &&
    api
      .passwordMove(vault.slug, item.id, to)
      .then(() => (flash(tr("{name} moved.", { name: item.title })), onClose(true)))
      .catch((e) => setError((e as Error).message));
  const gen = () => api.passwordGenerate().then((r) => set("password", r.password));
  // A field the item has (item.has) but that is not shown: dots, so it never looks empty.
  const HAS: Record<string, string> = { username: "username", password: "password", otp: "otp", notes: "notes", number: "card", cvc: "card" };
  const saved = (k: string) => !!item && !secrets && !v[k] && !!HAS[k] && item.has.includes(HAS[k]) && (k !== "username" || !item.user);
  const field = (k: string, en: string, secret = false) => {
    const label = tr(en);
    return (
    <Input
      type={secret && !secrets && !v[`show_${k}`] ? "password" : "text"}
      placeholder={saved(k) ? SAVED : label}
      className={`plain${saved(k) ? " pw-saved" : ""}`}
      data-tip={saved(k) ? tr(free ? "{field}: saved, hidden. Show opens it; typing replaces it." : "{field}: saved, hidden. Typing replaces it.", { field: label }) : undefined}
      value={v[k] ?? ""}
      onChange={(e) => set(k, e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && save()}
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
    />
    );
  };
  return (
    <div className="pw-form">
      {!item && (
        <Segmented label={tr("Kind")} value={kind} onChange={setKind} options={[{ value: "login", label: tr("Login") }, { value: "card", label: tr("Card") }, { value: "note", label: tr("Note") }]} />
      )}
      {field("title", "Title")}
      {kind === "login" && (
        <>
          {field("url", "Website, e.g. https://github.com/login")}
          {field("username", "Username or email", !free)}
          <div className="pw-actions">
            {field("password", "Password", true)}
            <Button variant="ghost" size="sm" onClick={gen} tip={tr("A strong new password")}>
              {tr("Generate")}
            </Button>
          </div>
          {item && free && item.has.includes("otp") && (
            <div className="pw-actions pw-code-row">
              <span className="muted small">{tr("One-time code")}</span>
              <OtpCode vault={vault} item={item} big flash={flash} />
            </div>
          )}
          {field("otp", "One-time code secret (otpauth://… or base32)", true)}
        </>
      )}
      {kind === "passkey" && (
        <div className="muted small">
          {tr("A passkey for {site}. It was made on your phone and signs in there: the phone app is your phone's passkey provider. Agents never use it.", { site: `${item?.hosts[0] ?? tr("a site")}${item?.user ? ` (${item.user})` : ""}` })}
        </div>
      )}
      {kind === "card" && (
        <>
          {field("number", item ? "Card number (unchanged unless you type it)" : "Card number", true)}
          {field("name", "Name on card")}
          {field("exp", "Expiry MM/YY")}
          {field("cvc", "Security code", true)}
          {field("zip", "Billing ZIP")}
        </>
      )}
      <Textarea className={`plain${saved("notes") ? " pw-saved" : ""}`} rows={2} placeholder={saved("notes") ? SAVED : tr("Notes")} value={v.notes ?? ""} onChange={(e) => set("notes", e.target.value)} aria-label={tr("Notes")} />
      {field("folder", "Folder (optional)")}
      <div className="pw-actions">
        {item && free && !secrets && kind !== "passkey" && (
          <Button variant="ghost" size="sm" onClick={reveal} tip={tr("Show the password and the other secrets")}>
            {tr("Show")}
          </Button>
        )}
        {item && !free && !secrets && <span className="muted small">{tr("Shown only in the phone app ({level})", { level: tr(LEVEL[vault.level].label).toLowerCase() })}</span>}
        {item && free && all.length > 1 && (
          <Select value="" placeholder={tr("Move to…")} onChange={(v) => v && move(v)} ariaLabel={tr("Move to")} options={all.filter((x) => x.slug !== vault.slug).map((x) => ({ value: x.slug, label: x.name }))} />
        )}
        {item && (
          <Button variant={drop ? "danger" : "ghost"} size="sm" onClick={remove} onBlur={() => setDrop(false)}>
            {tr(drop ? (item.archived ? "Click again: delete for good" : "Click again") : item.archived ? "Delete for good" : "Delete")}
          </Button>
        )}
        {item && item.versions > 0 && <span className="muted small">{tr("{n} older versions kept", { n: item.versions })}</span>}
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={() => onClose(false)}>
          {tr("Cancel")} <Kbd>Esc</Kbd>
        </Button>
        <Button variant="primary" size="sm" onClick={save}>
          {tr("Save")} <Kbd>⌘↵</Kbd>
        </Button>
      </div>
      {error && <Notice tone="danger" inline>{error}</Notice>}
    </div>
  );
}

const LAST_APP = "taskdesk:pw-import-app";

/** Import, two steps: pick the password manager (logo grid, type to filter, Enter picks the first), then its export
 *  steps and the file (drop or choose). The server detects the format itself; when the file is another app's export,
 *  the preview says so and imports it as what it is. */
function ImportFile({ page, onClose, flash, reload }: { page: Extract<PwPage, { available: true }>; onClose: () => void; flash: (t: string) => void; reload: () => void }) {
  const tr = useT();
  const tn = useTN();
  const [app, setApp] = useState<PwApp | null>(null);
  const [q, setQ] = useState("");
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<PwPreview | null>(null);
  const [target, setTarget] = useState(page.vaults[0]?.slug ?? "");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState("");
  const [split, setSplit] = useState<{ slug: string; name: string; suggestions: PwSplitSuggestion[] } | null>(null);
  const last = (() => {
    try {
      return localStorage.getItem(LAST_APP);
    } catch {
      return null;
    }
  })();
  // The app used last time comes first.
  const apps = [...PW_APPS].sort((a, b) => Number(b.id === last) - Number(a.id === last));
  const needle = q.trim().toLowerCase();
  const shown = needle ? apps.filter((a) => a.name.toLowerCase().includes(needle) || a.id.includes(needle)) : apps;
  const choose = (a: PwApp) => {
    setApp(a);
    setQ("");
    setFile(null);
    setPreview(null);
    setError("");
    try {
      localStorage.setItem(LAST_APP, a.id);
    } catch {
      /* private window */
    }
  };
  const back = () => (setApp(null), setFile(null), setPreview(null), setError(""));
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    setPreview(null);
    setReading(true);
    try {
      const data = await base64Of(f);
      setFile({ name: f.name, data });
      setPreview(await api.passwordPreview(f.name, data));
    } catch (e) {
      setFile(null);
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  const run = () => {
    if (!file || !preview) return;
    setBusy(true);
    api
      .passwordImport(target, file.name, file.data)
      .then((r) => {
        flash(tr(r.skipped ? "Imported: {added} new, {updated} updated, {skipped} skipped (nothing to keep). Delete the export file now: it holds every password in the clear." : "Imported: {added} new, {updated} updated. Delete the export file now: it holds every password in the clear.", { added: r.added, updated: r.updated, skipped: r.skipped }));
        setFile(null);
        reload();
        const dest = page.vaults.find((v) => v.slug === target);
        if (dest?.level === "free" && r.suggestions && r.suggestions.length > 0) {
          setSplit({ slug: dest.slug, name: dest.name, suggestions: r.suggestions });
        } else {
          onClose();
        }
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };
  // Esc: back to the apps, then closes. Enter in step 2 imports once the file is read.
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (app) back();
      else onClose();
    } else if (e.key === "Enter" && !app && shown[0] && (e.target as HTMLElement).tagName === "INPUT") {
      e.preventDefault();
      choose(shown[0]);
    } else if (e.key === "Enter" && app && preview && !busy && (e.target as HTMLElement).tagName !== "BUTTON" && (e.target as HTMLElement).tagName !== "SELECT") {
      e.preventDefault();
      run();
    }
  };
  const other = app && preview && !app.formats.includes(preview.format) && app.id !== "other";

  if (split) {
    return (
      <GuidedSplit
        fromSlug={split.slug}
        fromName={split.name}
        suggestions={split.suggestions}
        vaults={page.vaults}
        phone={page.phone || !!page.computer}
        flash={flash}
        onDone={(moved) => {
          if (moved) reload();
          onClose();
        }}
      />
    );
  }

  if (!app)
    return (
      <div className="pw-form pw-import" onKeyDown={onKey}>
        <div className="pw-import-head">
          <span className="set-label">{tr("Which password manager do you use?")}</span>
          <span className="mrow-fill" />
          <Input autoFocus className="plain pw-import-filter" placeholder={tr("Search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr("Search password managers")} spellCheck={false} />
        </div>
        <div className="pw-app-grid" role="list">
          {shown.map((a, i) => (
            <button type="button" role="listitem" key={a.id} className={`pw-app${needle && i === 0 ? " first" : ""}`} onClick={() => choose(a)} data-tip={needle && i === 0 ? "Enter" : undefined}>
              <PwAppLogo app={a} />
              <span className="pw-app-name">{tr(a.name)}</span>
              {a.id === last && !needle && <span className="pw-app-last muted">{tr("last time")}</span>}
            </button>
          ))}
          {shown.length === 0 && <div className="muted small">{tr("No match. Pick Other (CSV) when your app exports a CSV file.")}</div>}
        </div>
        <div className="pw-actions">
          <span className="small muted">{tr("Type to search, Enter picks the first.")}</span>
          <span className="mrow-fill" />
          <Button variant="ghost" size="sm" onClick={onClose} tip="Esc">
            {tr("Cancel")}
          </Button>
        </div>
      </div>
    );

  return (
    <div className="pw-form pw-import" onKeyDown={onKey}>
      <div className="pw-import-head">
        <PwAppLogo app={app} size={32} />
        <span className="set-label">{tr("Import from {name}", { name: tr(app.name) })}</span>
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={back} tip={tr("Pick another app · Esc")}>
          {tr("Change")}
        </Button>
      </div>
      <ol className="pw-steps">
        {app.steps.map((t) => (
          <li key={t}>{tr(t)}</li>
        ))}
        <li>{tr("Drop the file below.")}</li>
      </ol>
      <label
        className={`pw-drop${drag ? " over" : ""}${file ? " has" : ""}`}
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void pick(e.dataTransfer.files?.[0]);
        }}
      >
        <input autoFocus type="file" accept={app.accept} onChange={(e) => void pick(e.target.files?.[0])} aria-label={tr("Export file")} />
        {reading ? (
          <span>{tr("Reading…")}</span>
        ) : file ? (
          <span>
            <b>{file.name}</b> <span className="muted">· {tr("click to pick another")}</span>
          </span>
        ) : (
          <span>
            {tn("Drop the export file here or {choose}", { choose: <u>{tr("choose it")}</u> })} <span className="muted">({app.accept.split(",").join(" ")})</span>
          </span>
        )}
      </label>
      {preview && (
        <div className="small pw-preview">
          {other && <div className="pw-note">{tr("This file is a {format} export, not {app}. Taskdesk reads it as what it is.", { format: preview.label.replace(/ \(.*\)$/, ""), app: tr(app.name) })}</div>}
          {tr(preview.skipped ? "Found {logins} logins, {cards} cards, {notes} notes, {skipped} skipped." : "Found {logins} logins, {cards} cards, {notes} notes.", { logins: preview.logins, cards: preview.cards, notes: preview.notes, skipped: preview.skipped })}
          {preview.warnings.map((w) => (
            <div key={w} className="muted">
              {w}
            </div>
          ))}
        </div>
      )}
      {error && <Notice tone="danger" inline>{error}</Notice>}
      <div className="pw-actions">
        <span className="small">{tr("Into")}</span>
        <Select value={target} onChange={setTarget} ariaLabel={tr("Into vault")} options={page.vaults.map((v) => ({ value: v.slug, label: `${v.name} (${tr(LEVEL[v.level].label)})` }))} />
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={onClose}>
          {tr("Cancel")}
        </Button>
        <Button busy={busy} variant="primary" size="sm" disabled={!preview || busy} onClick={run} tip="Enter">
          {busy ? tr("Importing…") : preview ? tr("Import {n}", { n: preview.logins + preview.cards + preview.notes }) : tr("Import")}
        </Button>
      </div>
    </div>
  );
}

const SPLIT_CAT: Record<PwSplitSuggestion["category"], string> = {
  // i18n-ignore: translated at render
  card: "Card",
  // i18n-ignore: translated at render
  banking: "Banking",
  // i18n-ignore: translated at render
  shopping: "Shopping",
};

/** Guided split (#927): after an import into a free vault (or from that vault), suggest cards, banking, and shopping
 *  logins and let the person move the selected ones into a protected vault in one confirmed step. */
function GuidedSplit({
  fromSlug,
  fromName,
  suggestions,
  vaults,
  phone,
  onDone,
  flash,
}: {
  fromSlug: string;
  fromName: string;
  suggestions: PwSplitSuggestion[];
  vaults: Vault[];
  phone: boolean;
  onDone: (moved: boolean) => void;
  flash: (t: string) => void;
}) {
  const tr = useT();
  const protectedVaults = vaults.filter((v) => v.level !== "free" && v.slug !== fromSlug);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(suggestions.map((s) => s.id)));
  const [dest, setDest] = useState<string>(protectedVaults[0]?.slug ?? "__new__");
  const [newName, setNewName] = useState(() => tr("Protected"));
  const [newLevel, setNewLevel] = useState<"approval" | "never">("approval");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const creating = dest === "__new__";
  const canMove = picked.size > 0 && !busy && (!creating || (phone && newName.trim().length > 0));

  const move = () => {
    if (!canMove) return;
    setBusy(true);
    setError("");
    const target = creating ? { newVault: { name: newName.trim(), level: newLevel } } : { to: dest };
    api
      .passwordMoveMany(fromSlug, [...picked], target)
      .then((r) => {
        const name = r.vault?.name ?? protectedVaults.find((v) => v.slug === r.to)?.name ?? r.to;
        flash(tr("Moved {n} items to {name}.", { n: r.moved, name }));
        onDone(true);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className="pw-form pw-import"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone(false);
        }
      }}
    >
      <div className="pw-import-head pw-split-head">
        <span className="set-label">{tr("Protect banking, shopping and cards?")}</span>
        <div className="pw-split-head-btns">
          <Button variant="ghost" size="sm" onClick={() => setPicked(new Set(suggestions.map((s) => s.id)))}>
            {tr("Select all")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())}>
            {tr("Select none")}
          </Button>
        </div>
      </div>
      <div className="small muted">
        {tr("These {n} items are in {vault} (agents fill without asking). Uncheck any you want to keep there, then move the rest in one step.", { n: suggestions.length, vault: fromName })}
      </div>
      <div className="pw-split-list" role="list">
        {suggestions.map((s) => (
          <label key={s.id} className="pw-split-row" role="listitem">
            <Checkbox checked={picked.has(s.id)} onCheckedChange={() => toggle(s.id)} />
            <span className="pw-split-title">{s.title}</span>
            <span className="pw-split-host muted">{s.host ?? ""}</span>
            <Badge tone="outline">{tr(SPLIT_CAT[s.category])}</Badge>
          </label>
        ))}
      </div>
      <div className="pw-actions">
        <span className="small">{tr("Move into")}</span>
        <Select
          value={dest}
          onChange={setDest}
          ariaLabel={tr("Protected vault")}
          options={[
            ...protectedVaults.map((v) => ({ value: v.slug, label: `${v.name} (${tr(LEVEL[v.level].label)})` })),
            { value: "__new__", label: tr("New protected vault…") },
          ]}
        />
        {creating && (
          <>
            <Input className="plain" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={tr("Vault name")} aria-label={tr("Vault name")} />
            <Segmented
              label={tr("Level")}
              value={newLevel}
              onChange={(v) => setNewLevel(v as "approval" | "never")}
              options={[
                { value: "approval", label: tr(LEVEL.approval.label), disabled: !phone, tip: tr(LEVEL.approval.tip) },
                { value: "never", label: tr(LEVEL.never.label), disabled: !phone, tip: tr(LEVEL.never.tip) },
              ]}
            />
          </>
        )}
      </div>
      {creating && !phone && (
        <div className="muted small">
          {tr("“Asks you” and “Never for agents” need a device that holds their key: set up this computer above, or the phone app (Settings › Protected).")}
        </div>
      )}
      {error && <Notice tone="danger" inline>{error}</Notice>}
      <div className="pw-actions">
        <span className="mrow-fill" />
        <Button variant="ghost" size="sm" onClick={() => onDone(false)} tip="Esc">
          {tr("Keep all here")}
        </Button>
        <Button variant="primary" size="sm" disabled={!canMove} onClick={move}>
          {busy ? tr("Moving…") : tr("Move {n} items", { n: picked.size })}
        </Button>
      </div>
    </div>
  );
}

function CopyConnected({ page, flash, reload }: { page: Extract<PwPage, { available: true }>; flash: (t: string) => void; reload: () => void }) {
  const tr = useT();
  const free = page.connected.filter((c) => c.tier === "free");
  const [from, setFrom] = useState(free[0]?.slug ?? "");
  const [to, setTo] = useState(page.vaults[0]?.slug ?? "");
  const [sync, setSync] = useState(true);
  const syncId = useId();
  const [busy, setBusy] = useState(false);
  const syncing = page.vaults.filter((v) => v.from?.sync);
  const run = () => {
    setBusy(true);
    api
      .passwordCopy(from, to, sync)
      .then((r) => (flash(tr(r.failed ? "Copied: {added} new, {updated} updated, {failed} could not be read." : "Copied: {added} new, {updated} updated.", { added: r.added, updated: r.updated, failed: r.failed })), reload()))
      .catch((e) => flash((e as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <SetGroup title={tr("Copy a connected vault in")} note={tr("Reads every login of a connected vault that fills at once and stores it in one of your vaults. Kept in sync: copied again every 6 hours. Vaults that ask you each time cannot be read by the server: export them from the app and import the file.")}>
      <div className="pw-actions">
        <Select value={from} onChange={setFrom} ariaLabel={tr("From")} options={free.map((c) => ({ value: c.slug, label: `${c.name} (${c.manager})` }))} />
        <span className="small">{tr("into")}</span>
        <Select value={to} onChange={setTo} ariaLabel={tr("Into")} options={page.vaults.map((v) => ({ value: v.slug, label: v.name }))} />
        <span className="pw-check small">
          <Checkbox id={syncId} checked={sync} onCheckedChange={(c) => setSync(c === true)} />
          <Label htmlFor={syncId} className="pw-check-label">{tr("Keep in sync")}</Label>
        </span>
        <Button variant="primary" size="sm" disabled={busy || !from || !to} onClick={run}>
          {tr(busy ? "Copying…" : "Copy")}
        </Button>
      </div>
      {syncing.map((v) => (
        <SetRow key={v.slug} label={`${v.name} ← ${page.connected.find((c) => c.slug === v.from!.vault)?.name ?? v.from!.vault}`}>
          <span className="muted small">{v.from!.error ? v.from!.error : v.from!.at ? tr("last copied {when}", { when: new Date(v.from!.at).toLocaleString(uiLocale()) }) : ""}</span>
          <Button variant="ghost" size="sm" onClick={() => void api.passwordStopSync(v.slug).then(reload)}>
            {tr("Stop syncing")}
          </Button>
        </SetRow>
      ))}
    </SetGroup>
  );
}
