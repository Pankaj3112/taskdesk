// Settings › Passwords (server): Taskdesk's own password manager first (server/pwstore.ts, docs/passwords.md: vaults
// with a level each, items, import from every common password manager, copying a connected vault in), then the
// connected password managers (docs/logins.md): 1Password, Bitwarden / Vaultwarden or a KeePass file
// (server/pwmanagers.ts), the quickest of which is a free vault from a read-only credential typed into hidden fields
// (checked and stored on the server, never shown or sent back). Vaults that ask each time are set up on the phone or the
// computer, where their tokens stay sealed.
import { useRef, useState } from "react";
import { api } from "./api.ts";
import { OwnVaults } from "./PasswordVaults.tsx";
import { useSiteLogins } from "./Mac.tsx";
import { SetGroup, SetRow, SetTitle } from "./Settings.tsx";
import { Notice, Segmented, Button, Kbd, SkeletonRows } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { useT, useTN } from "./i18n.ts";

type Manager = "onepassword" | "bitwarden" | "keepassxc";
const LABEL: Record<Manager, string> = { onepassword: "1Password", bitwarden: "Bitwarden", keepassxc: "KeePassXC" };
/** The fields of a free vault per manager: [key, placeholder, secret?, optional?]. "name" is the vault (scope). */
const FIELDS: Record<Manager, [string, string, boolean, boolean?][]> = {
  onepassword: [
    ["name", "Vault name", false],
    ["token", "Service account token (ops_…)", true],
  ],
  bitwarden: [
    ["name", "Folder, collection or organization", false],
    ["server", "Server, e.g. https://vault.bitwarden.eu", false, true],
    ["clientId", "API key client_id (user.…)", false],
    ["clientSecret", "API key client_secret", true],
    ["password", "Master password", true],
  ],
  keepassxc: [
    ["name", "Group (e.g. Agents)", false],
    ["file", "Path of the .kdbx on this server", false],
    ["password", "Database password", true, true],
    ["keyFile", "Key file path on this server", false, true],
  ],
};
// Translated at render (howOf), so a language change shows at once.
function howOf(m: Manager, tr: (k: string) => string, tn: ReturnType<typeof useTN>): React.ReactNode {
  if (m === "onepassword")
    return tn("In 1Password: Developer › Service accounts › New, with “Read items” on one vault ({how}).", {
      how: (
        <a href="https://developer.1password.com/docs/service-accounts/get-started" target="_blank" rel="noreferrer">
          {tr("how")}
        </a>
      ),
    });
  if (m === "bitwarden")
    return tn(
      "Bitwarden or a self-hosted Vaultwarden: Account settings › Security › Keys › View API key ({how}). Best a separate account for agents, with only the folder or collection they may use. Only items in the folder, collection or organization you name are ever read.",
      {
        how: (
          <a href="https://bitwarden.com/help/personal-api-key/" target="_blank" rel="noreferrer">
            {tr("how")}
          </a>
        ),
      },
    );
  return tr("A KeePass database (.kdbx) on this server, e.g. one you keep in sync with KeePassXC. Only entries in the group you name are ever read; the recycle bin and old versions never.");
}

export function PasswordsPage({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const tn = useTN();
  const [page, reload] = useSiteLogins();
  const [manager, setManager] = useState<Manager>("onepassword");
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drop, setDrop] = useState<string | null>(null);
  // The form to connect one stays folded until asked for: the page starts with the person's own vaults.
  const [connecting, setConnecting] = useState(false);
  // Read from the fields when a button is pressed too (an agent's computer use may set a value without an input event).
  const refs = useRef<Record<string, HTMLInputElement | null>>({});

  if (!page)
    return (
      <>
        <SetTitle title={tr("Passwords")} />
        <SetGroup title={tr("Your vaults")}>
          <SkeletonRows rows={2} label={tr("Loading…")} className="set-skel" />
        </SetGroup>
        <SetGroup title={tr("Connected password managers")}>
          <SkeletonRows rows={2} label={tr("Loading…")} className="set-skel" />
        </SetGroup>
      </>
    );
  if (!page.available)
    return (
      <>
        <SetTitle title={tr("Passwords")} />
        <SetGroup note={tr("Website logins from your password manager work when agents run on a server.")}>{null}</SetGroup>
      </>
    );

  const fields = FIELDS[manager];
  const valOf = (k: string) => (refs.current[k]?.value ?? vals[k] ?? "").trim();
  const clearSecrets = () => {
    // Secrets leave the page either way: they are on the server now, or they have to be typed again.
    const next = { ...vals };
    for (const [k, , secret] of fields) if (secret) {
      delete next[k];
      if (refs.current[k]) refs.current[k]!.value = "";
    }
    setVals(next);
  };
  const add = () => {
    const missing = fields.find(([k, , , optional]) => !optional && !valOf(k));
    if (missing) return setError(tr("{field} is missing.", { field: tr(missing[1]) }));
    if (manager === "keepassxc" && !valOf("password") && !valOf("keyFile")) return setError(tr("A password or a key file is needed."));
    const n = valOf("name");
    setBusy(true);
    setError("");
    const call =
      manager === "onepassword"
        ? api.siteLoginsAddFree(n, valOf("token"))
        : api.siteLoginsAddFreeOther(
            manager,
            n,
            manager === "bitwarden" ? valOf("server") || "https://vault.bitwarden.com" : valOf("file"),
            Object.fromEntries(fields.filter(([k]) => k !== "name").map(([k]) => [k, valOf(k)]).filter(([, v]) => v)),
          );
    call
      .then((r) => {
        setVals({});
        for (const k of Object.keys(refs.current)) if (refs.current[k]) refs.current[k]!.value = "";
        flash(tr("{name} added: {n} logins agents can use.", { name: r.vault.name, n: r.vault.items ?? 0 }));
        setConnecting(false);
        reload();
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        clearSecrets();
        setBusy(false);
      });
  };
  const remove = (slug: string, vault: string, m: Manager) => {
    if (drop !== slug) return setDrop(slug);
    setDrop(null);
    api
      .siteLoginsRemove(slug)
      .then(() => (flash(m === "onepassword" ? tr("{name} removed. Delete its service account in 1Password too.", { name: vault }) : m === "bitwarden" ? tr("{name} removed. Rotate the API key in Bitwarden too.", { name: vault }) : tr("{name} removed.", { name: vault })), reload()))
      .catch((e) => flash((e as Error).message));
  };

  const tierText = (t: string) => tr(t === "free" ? "Fills at once" : t === "request" ? "Asks you each time" : "Asks you per item");
  const connected = page.vaults.filter((v) => v.manager !== "taskdesk");
  return (
    <>
      <SetTitle title={tr("Passwords")} />
      <OwnVaults flash={flash} />
      <SetGroup
        title={tr("Connected password managers")}
        note={tr("Logins stay in that app and Taskdesk reads them from there. Agents never see a password or a card number: Taskdesk types them into the page. Copy a connected vault into one of yours above to stop depending on it.")}
        actions={
          !connecting && (
            <Button size="sm" onClick={() => setConnecting(true)} tip={tr("1Password, Bitwarden or KeePassXC, a vault that fills at once")}>
              {tr("Connect")}
            </Button>
          )
        }
      >
        {connected.length === 0 && <SetRow label={tr("None connected")}>{tr("Optional")}</SetRow>}
        {connected.map((v) => ({ ...v, manager: (v.manager ?? "onepassword") as Manager })).map((v) => (
          <SetRow key={v.slug} label={v.name} tip={tr(v.tier === "free" ? "Free: agents use these logins without asking you" : "On request: you approve on your phone or computer (fingerprint or face)")}>
            <span className="muted small">
              {LABEL[v.manager ?? "onepassword"]} · {tierText(v.tier)}
              {v.items !== null ? ` · ${tr("{n} logins", { n: v.items })}` : ""}
            </span>
            <Button variant={drop === v.slug ? "danger" : "ghost"} size="sm" onClick={() => remove(v.slug, v.name, v.manager ?? "onepassword")} onBlur={() => setDrop(null)}>
              {tr(drop === v.slug ? "Click again to remove" : "Remove")}
            </Button>
          </SetRow>
        ))}
      </SetGroup>

      {connecting && (
      <SetGroup
        title={tr("Connect a vault that fills at once")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => (setConnecting(false), setError(""))}>
            {tr("Cancel")}
          </Button>
        }
        note={
          <>
            {howOf(manager, tr, tn)} {tr("Put only logins there that agents may use without asking you. Passwords and keys are checked, kept on this server only, and never shown or sent back.")}
          </>
        }
      >
        <Segmented label={tr("Password manager")} value={manager} onChange={(m) => (setManager(m), setError(""))} options={(Object.keys(LABEL) as Manager[]).map((m) => ({ value: m, label: LABEL[m] }))} />
        <div className="team-keyform" style={fields.length > 2 ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 } : undefined}>
          {fields.map(([k, placeholder, secret, optional], i) => (
            <Input
              key={`${manager}-${k}`}
              ref={(el) => {
                refs.current[k] = el;
              }}
              type={secret ? "password" : "text"}
              value={vals[k] ?? ""}
              onChange={(e) => setVals({ ...vals, [k]: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                const next = fields[i + 1];
                if (next) refs.current[next[0]]?.focus();
                else add();
              }}
              className="plain"
              placeholder={optional ? tr("{field} (optional)", { field: tr(placeholder) }) : tr(placeholder)}
              spellCheck={false}
              autoComplete={secret ? "new-password" : "off"}
              aria-label={tr(placeholder)}
            />
          ))}
          <Button variant="primary" size="sm" style={fields.length > 2 ? { justifySelf: "end" } : undefined} disabled={busy} onClick={add} aria-label={tr("Add the vault")}>
            {tr(busy ? "Checking…" : "Add")} <Kbd>↵</Kbd>
          </Button>
        </div>
        {error && <Notice tone="danger" inline>{error}</Notice>}
      </SetGroup>
      )}

      <SetGroup title={tr("More")}>
        <SetRow label={tr("Vaults that ask you each time, and cards")} tip={tr("Their tokens stay sealed to your phone (and your computer once paired): the server cannot open them alone")}>
          {tr("Phone app › Settings › Protected › Website logins")}
        </SetRow>
      </SetGroup>
    </>
  );
}
