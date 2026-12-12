// Settings (⌘, · the gear in the sidebar · ⌘K "Settings"): every setting of Taskdesk on one screen, like the
// iPhone's Settings. Left the sections, right the open one. The heavy sections are the existing dialogs
// (accounts, connectors, Your Mac, places, iPhone pairing, Taskdesk Chrome), drawn inside <Embedded> so they keep
// their own state and calls; App passes them in `panes`. The small switches live here and call App's toggles.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { t as tt, useT } from "./i18n.ts";
import { api, type ProfilePicture } from "./api.ts";
import { Avatar } from "./Team.tsx";
import { myId } from "./team.ts";
import { forgetLinkChoice, linkChoice, rememberLinkChoice, type LinkHow } from "./links.ts";
import { canNotify } from "./notify.ts";
import { ensureWebPush, stopWebPush, webPushPossible } from "./webpush.ts";
import { I } from "./icons.tsx";
import { Embedded, keyAway } from "./surface.tsx";
import { catalogEntries, findRow, hitWhere, markParts, searchSettings, settingsRows, type SearchCtx } from "./settingssearch.ts";
import { Badge, Button, InfoTip, Segmented, Switch, shortNote, Kbd } from "./ui.tsx";
import { IconButton } from "./ui/parts.tsx";
import { isTyping } from "./typing.ts";
import { Input } from "./components/ui/input.tsx";
import { Label } from "./components/ui/label.tsx";

export type SettingsId =
  | "accounts"
  | "providers"
  | "behavior"
  | "logins"
  | "passwords"
  | "secrets"
  | "github"
  | "connectors"
  | "webhooks"
  | "folders"
  | "mac"
  | "import"
  | "places"
  | "usage"
  | "load"
  | "memory"
  | "voice"
  | "notifications"
  | "phone"
  | "network"
  | "whatsapp"
  | "telegram"
  | "slack"
  | "discord"
  | "email"
  | "chats"
  | "browser"
  | "reports"
  | "care"
  | "people"
  | "general"
  | "features";

/** A section in the list: its title, which group it sits in, a short state on the right, and its key if it has one. */
export type SettingsSection = {
  id: SettingsId;
  label: string;
  group: string;
  state?: string;
  warn?: boolean;
  keys?: string;
  /** A page inside another section (a messenger inside Personal assistant, Per folder inside Connectors): not in the list,
   *  its parent stays marked, and the page gets a back link to it. Search still finds its rows. */
  parent?: SettingsId;
};

export function Settings({
  sections,
  section,
  onSection,
  onClose,
  ctx,
  jump,
  beside = false,
  onBeside,
  children,
}: {
  sections: SettingsSection[];
  section: SettingsId;
  onSection: (id: SettingsId) => void;
  onClose: () => void;
  /** What this app is, for which rows the search may show. */
  ctx: SearchCtx;
  /** A row to show once its section is open (from ⌘K): the text to find on the page. */
  jump?: { find: string; at: number } | null;
  /** Shown beside the chat (the column right of it) instead of over the whole window. */
  beside?: boolean;
  /** Switch between beside the chat and full screen (⇧⌘,); missing where only one fits (no task open, a phone). */
  onBeside?: () => void;
  children: ReactNode;
}) {
  const tr = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  // Beside the chat, Settings' own keys (⌘F, /) count only while the person works in it: the chat keeps its own.
  const outside = keyAway;
  const navRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const current = sections.find((s) => s.id === section) ?? sections[0];
  const listed = sections.filter((s) => !s.parent);
  const parent = current.parent ? sections.find((s) => s.id === current.parent) : undefined;
  const marked = parent?.id ?? current.id;
  // Search (/ or ⌘F): every row of every section; the list of sections gives way to the hits while it has text.
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [target, setTarget] = useState<{ find: string; at: number } | null>(null);
  const rows = useMemo(() => settingsRows(sections, ctx, catalogEntries(ctx.mp)), [sections, ctx.server, ctx.mp, ctx.electron]); // eslint-disable-line react-hooks/exhaustive-deps
  const hits = useMemo(() => searchSettings(q, rows), [q, rows]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    navRef.current?.querySelector(".settings-hit.on")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useEffect(() => {
    if (jump) setTarget(jump);
  }, [jump]);
  const open = (i: number) => {
    const h = hits[i];
    if (!h) return;
    setActive(i);
    onSection(h.section);
    setTarget(h.isSection ? null : { find: h.find, at: Date.now() });
    if (h.isSection) paneRef.current?.scrollTo(0, 0);
  };
  // Show the row: its section loads its data first, so look for it a few times, then scroll to it and light it up.
  useEffect(() => {
    if (!target) return;
    let tries = 0;
    let lit: HTMLElement | null = null;
    let off: number | undefined;
    const look = window.setInterval(() => {
      const pane = paneRef.current;
      const el = pane && findRow(pane, target.find);
      if (el || ++tries > 30) {
        window.clearInterval(look);
        if (!el) return;
        el.scrollIntoView({ block: "center", behavior: tries > 1 ? "smooth" : "auto" });
        el.classList.remove("set-hit");
        void el.offsetWidth; // restart the glow when the same row is picked again
        el.classList.add("set-hit");
        lit = el;
        off = window.setTimeout(() => el.classList.remove("set-hit"), 2200);
      }
    }, 100);
    return () => {
      window.clearInterval(look);
      window.clearTimeout(off);
      lit?.classList.remove("set-hit");
    };
  }, [target, current.id]);
  const qRef = useRef(q);
  qRef.current = q;
  // ⌘F always; / when the open page has no search of its own (Connectors and Passwords use / for theirs). A layout
  // effect, so this listener comes before the embedded pages' own (theirs are plain effects): Esc in the box with text
  // empties it instead of closing the page (Your computer, Phone app and Connectors catch Esc first otherwise).
  useLayoutEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape" && document.activeElement === searchRef.current && qRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setQ("");
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (outside()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || outside()) return;
      const el = document.activeElement as HTMLElement | null;
      if (isTyping(e)) return;
      window.setTimeout(() => {
        if (e.defaultPrevented || document.activeElement !== el) return;
        searchRef.current?.focus();
      });
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  // ↑ / ↓ move between sections while the list has the focus; Esc closes (App, and the dialogs' own Esc).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (q.trim() || !navRef.current?.contains(document.activeElement) || document.activeElement === searchRef.current) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const i = listed.findIndex((s) => s.id === marked);
      const next = listed[(i + (e.key === "ArrowDown" ? 1 : -1) + listed.length) % listed.length];
      onSection(next.id);
      navRef.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [listed, marked, onSection, q]);
  useEffect(() => {
    paneRef.current?.scrollTo(0, 0);
  }, [current.id]);
  const searchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    // Esc with text: the window listener above empties the box; an empty box lets Esc close Settings
    if (e.key === "Escape") return;
    if (!q.trim()) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        navRef.current?.querySelector<HTMLButtonElement>(`[data-id="${marked}"]`)?.focus();
      }
      return;
    }
    const down = e.key === "ArrowDown" || (e.ctrlKey && e.key === "n");
    const up = e.key === "ArrowUp" || (e.ctrlKey && e.key === "p");
    if (down) setActive((i) => Math.min(hits.length - 1, i + 1));
    else if (up) setActive((i) => Math.max(0, i - 1));
    else if (e.key === "Enter") open(active);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // On a narrow window the sections are one row that scrolls sideways: keep the open one in view.
  useEffect(() => {
    navRef.current?.querySelector<HTMLButtonElement>(`[data-id="${marked}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [marked]);
  useEffect(() => {
    // Beside the chat, a reply being typed keeps its focus (an agent may open Settings there).
    if (beside && isTyping()) return;
    navRef.current?.querySelector<HTMLButtonElement>(`[data-id="${marked}"]`)?.focus({ preventScroll: true });
    // only when Settings opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const groups: { name: string; items: SettingsSection[] }[] = [];
  for (const s of listed) {
    const g = groups.find((x) => x.name === s.group);
    if (g) g.items.push(s);
    else groups.push({ name: s.group, items: [s] });
  }
  return (
    <div ref={rootRef} className={beside ? "settings beside preview" : "settings"} role={beside ? "complementary" : "dialog"} aria-label={tr("Settings")}>
      <div className="settings-top">
        {!beside && (
          <Button variant="ghost" size="sm" className="page-back" onClick={onClose} tip={tr("Back · esc")}>
            <I.back />
            <span>{tr("Back")}</span>
          </Button>
        )}
        <h1>{tr("Settings")}</h1>
        {onBeside && (
          <IconButton label={beside ? tr("Full screen") : tr("Beside the chat")} tip={beside ? tr("Full screen · ⇧⌘,") : tr("Beside the chat · ⇧⌘,")} onClick={onBeside}>
            {beside ? <I.expand /> : <I.panel />}
          </IconButton>
        )}
        {beside && (
          <IconButton label={tr("Close Settings")} tip={tr("Close · ⌘,")} onClick={onClose}>
            <I.close />
          </IconButton>
        )}
      </div>
      <div className="settings-body">
        <nav className="settings-nav" ref={navRef} aria-label={tr("Sections")}>
          {/* A click anywhere on the box puts the cursor in its field (it is no <label>: the clear button sits in it). */}
          <div className={`settings-search ${q ? "on" : ""}`} data-tip={tr("Search all settings · / or ⌘F")} onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), searchRef.current?.focus())}>
            <I.search />
            <Input
              bare
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={searchKey}
              placeholder={tr("Search settings")}
              spellCheck={false}
              aria-label={tr("Search settings")}
              role="combobox"
              aria-expanded={!!q.trim()}
              aria-controls="settings-hits"
              aria-activedescendant={hits[active] ? `settings-hit-${active}` : undefined}
            />
            {q ? (
              <IconButton
                size="xs"
                className="search-clear"
                label={tr("Clear search")}
                tip={tr("Clear · esc")}
                onClick={() => {
                  setQ("");
                  searchRef.current?.focus();
                }}
              >
                <I.close />
              </IconButton>
            ) : (
              <Kbd>/</Kbd>
            )}
          </div>
          {q.trim() ? (
            <div className="settings-hits" id="settings-hits" role="listbox" aria-label={tr("Settings found")}>
              {hits.length === 0 && <div className="settings-none">{tr("Nothing found for “{q}”.", { q: q.trim() })}</div>}
              {hits.map((h, i) => (
                // An option of the combobox's list (aria-activedescendant): ↑ ↓ and Enter in the field pick it, so no tab stop.
                <div
                  key={h.key}
                  id={`settings-hit-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`settings-hit ${i === active ? "on" : ""} ${h.section === current.id && (h.isSection || i === active) ? "here" : ""}`}
                  onMouseMove={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => open(i)}
                >
                  <span className="settings-hit-label">
                    {markParts(tr(h.label), q).map(([t, m], j) => (m ? <mark key={j}>{t}</mark> : <span key={j}>{t}</span>))}
                  </span>
                  <span className="settings-hit-where">{hitWhere(h, (x) => tr(x))}</span>
                </div>
              ))}
            </div>
          ) : (
          groups.map((g) => (
            <div className="settings-group" key={g.name}>
              <div className="settings-group-name">{tr(g.name)}</div>
              {g.items.map((s) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={s.id}
                  data-id={s.id}
                  className={`settings-item ${s.id === marked ? "sel" : ""}`}
                  aria-current={s.id === marked ? "page" : undefined}
                  onClick={() => onSection(s.id)}
                >
                  <span className="settings-item-label">{tr(s.label)}</span>
                  {s.state && <span className={`settings-item-state ${s.warn ? "warn" : ""}`}>{tr(s.state)}</span>}
                  {s.keys && !s.state && <span className="settings-item-keys">{s.keys}</span>}
                </Button>
              ))}
            </div>
          ))
          )}
        </nav>
        <div className="settings-pane" ref={paneRef}>
          <div className="settings-pane-inner" key={current.id}>
            {parent && (
              <Button variant="ghost" size="sm" className="page-back set-parent" onClick={() => onSection(parent.id)} tip={tr("Back to {section}", { section: tr(parent.label) })}>
                <I.back />
                <span>{tr(parent.label)}</span>
              </Button>
            )}
            <Embedded.Provider value={true}>{children}</Embedded.Provider>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A block of rows in one quiet box (the Models page's look): an optional head inside the box, an optional short
 *  note at its foot. `tip`: what the block is for, on hover of the head (no paragraphs on the page). */
export function SetGroup({ title, tip, note, actions, children }: { title?: ReactNode; tip?: string; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const tr = useT();
  return (
    <div className="mgroup set-group">
      {title && (
        <div className="mgroup-head" data-tip={tip && tr(tip)}>
          <span className="mgroup-text">
            <span className="mgroup-title">
              {typeof title === "string" ? tr(title) : title}
              {note && !shortNote(note) && <InfoTip>{typeof note === "string" ? tr(note) : note}</InfoTip>}
            </span>
            {note && shortNote(note) && <span className="mgroup-sub">{typeof note === "string" ? tr(note) : note}</span>}
          </span>
          {actions && <span className="mgroup-actions">{actions}</span>}
        </div>
      )}
      {children}
      {note && !title && <p className="mgroup-note">{typeof note === "string" ? tr(note) : note}</p>}
    </div>
  );
}

/** One switch row: the label left, the switch right; the whole row toggles. `tip` says what it does: an ⓘ after the
 *  label shows it on hover or focus (a click on the ⓘ does not toggle the switch). */
export function SetSwitch({ label, on, onChange, keys, disabled, tip }: { label: string; on: boolean; onChange: (on: boolean) => void; keys?: string; disabled?: boolean; tip?: string }) {
  const tr = useT();
  const id = useId();
  return (
    <Label htmlFor={id} className={`mrow set-row ${disabled ? "off" : ""}`} data-tip={!tip && keys ? keys : undefined}>
      <span className="set-label">
        <span id={`${id}l`}>{tr(label)}</span>
        {tip && <RowInfo tip={tip} />}
        {keys && <Kbd>{keys}</Kbd>}
      </span>
      <Switch id={id} aria-labelledby={`${id}l`} checked={on} disabled={disabled} onCheckedChange={onChange} />
    </Label>
  );
}

/** The ⓘ of a settings row: its tip in a small card. Inside a switch row's label a click must not toggle the switch. */
function RowInfo({ tip }: { tip: string }) {
  const tr = useT();
  return (
    <span className="set-info" onClick={(e) => e.preventDefault()}>
      <InfoTip>{tr(tip)}</InfoTip>
    </span>
  );
}

/** A row with a value or a button on the right. */
export function SetRow({ label, sub, tip, children }: { label: ReactNode; sub?: ReactNode; tip?: string; children?: ReactNode }) {
  const tr = useT();
  return (
    <div className="mrow set-row">
      {sub ? (
        <span className="set-label set-label-2">
          <span>
            {typeof label === "string" ? tr(label) : label}
            {tip && <RowInfo tip={tip} />}
          </span>
          <span className="set-sub">{sub}</span>
        </span>
      ) : (
        <span className="set-label">
          {typeof label === "string" ? tr(label) : label}
          {tip && <RowInfo tip={tip} />}
        </span>
      )}
      <span className="set-value">{children}</span>
    </div>
  );
}

/** A section's head: its title, and the page's actions on the right (the one primary action last). */
export function SetTitle({ title, sub, info, children }: { title: string; sub?: ReactNode; info?: ReactNode; children?: ReactNode }) {
  const tr = useT();
  return (
    <div className={`mpage-head ${sub ? "with-sub" : ""}`}>
      <span className="mpage-text">
        <h2>
          {tr(title)}
          {info && <InfoTip>{info}</InfoTip>}
        </h2>
        {sub && <p className="mpage-sub">{sub}</p>}
      </span>
      <span className="mrow-fill" />
      {children}
    </div>
  );
}

/** Server mode: where a link of a card or a message opens. The same choice the link popup remembers (links.ts), kept for good here. */
export function LinkWhere() {
  const tr = useT();
  const [how, setHow] = useState<LinkHow | null>(() => linkChoice());
  const pick = (h: LinkHow | null) => {
    if (h) rememberLinkChoice(h, "forever");
    else forgetLinkChoice();
    setHow(h);
  };
  const opts: [LinkHow | null, string][] = [
    [null, "Ask each time"],
    ["server", "Server browser"],
    ["here", "This device"],
  ];
  return (
    <Segmented label={tr("Open links")} value={how ?? "ask"} options={opts.map(([h, label]) => ({ value: h ?? "ask", label: tr(label) }))} onChange={(v) => pick(v === "ask" ? null : (v as LinkHow))} />
  );
}

/** Browser notifications of this browser (the Mac app has none; the iPhone has its own switch). */
export function BrowserNotify({ onChange }: { onChange: (on: boolean) => void }) {
  const tr = useT();
  const [state, setState] = useState(() => canNotify());
  const ask = () =>
    void Notification.requestPermission().then((p) => {
      setState(canNotify());
      onChange(p === "granted");
    });
  // The browser says nothing when the person changes it in the site settings: read it again on demand and on return.
  const recheck = () => {
    const now = canNotify();
    setState(now);
    if (now === "on") onChange(true);
  };
  useEffect(() => {
    const on = () => setState(canNotify());
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, []);
  return (
    <SetRow label={tr("This browser")} tip={tr("A system notification when a task needs you and this tab is in the background")}>
      {state === "on" ? (
        <Badge tone="ok">{tr("On")}</Badge>
      ) : state === "ask" ? (
        <Button variant="primary" size="sm" onClick={ask}>
          {tr("Turn on")}
        </Button>
      ) : typeof Notification === "undefined" || !window.isSecureContext ? (
        <span className="muted">{tr("Not possible on this page")}</span>
      ) : (
        <>
          <Badge tone="bad" tip={tr("To allow: the icon left of the address › Notifications › Allow, then reload")}>
            {tr("Blocked")}
          </Badge>
          <Button variant="ghost" size="sm" onClick={recheck} tip={tr("Read the browser's permission again")}>
            {tr("Check again")}
          </Button>
        </>
      )}
    </SetRow>
  );
}

/** Web Push of this browser (web/webpush.ts): notifications also with no Taskdesk tab open. Shown once the browser's
 *  notifications are on. */
export function WebPushRow() {
  const tr = useT();
  const [endpoint, setEndpoint] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState("");
  const on = (force = false) =>
    ensureWebPush(force)
      .then((ep) => setEndpoint(ep))
      .catch((e) => {
        setEndpoint(null);
        setNote((e as Error).message);
      });
  useEffect(() => {
    if (canNotify() === "on") void on();
  }, []);
  if (!webPushPossible() || canNotify() !== "on") return null;
  const test = () => {
    if (!endpoint) return;
    setNote(tr("Sending…"));
    api
      .webPushTest(endpoint)
      .then((r) => setNote(r.ok ? tr("Sent. It should show in a few seconds.") : tr("The push service refused it ({status}).", { status: r.status })))
      .catch((e) => setNote((e as Error).message));
  };
  const off = () =>
    void stopWebPush()
      .then(() => setEndpoint(null))
      .catch((e) => setNote((e as Error).message));
  return (
    <SetRow label={tr("With no tab open")} tip={tr("Web Push: a notification also when no Taskdesk tab is open. End to end encrypted; the browser's push service sees only ciphertext")}>
      {endpoint === undefined ? (
        <span className="muted">…</span>
      ) : endpoint ? (
        <>
          <Badge tone="ok">{tr("On")}</Badge>
          <Button variant="ghost" size="sm" onClick={test} tip={tr("A test notification to this browser")}>
            {tr("Send a test")}
          </Button>
          <Button variant="ghost" size="sm" onClick={off} tip={tr("No notifications here while no tab is open")}>
            {tr("Turn off")}
          </Button>
        </>
      ) : (
        <Button variant="primary" size="sm" onClick={() => void on(true)}>
          {tr("Turn on")}
        </Button>
      )}
      {note && <span className="muted">{note}</span>}
    </SetRow>
  );
}

/** The name agents use for you: each person's own (on a shared server it is saved in the team list, people.json). */
/** Make a picture square and small (256 px, cut from the middle) before it goes to the server. */
export async function squarePicture(file: File, size = 256): Promise<string> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) throw new Error(tt("This browser cannot read the picture."));
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  bmp.close();
  const webp = canvas.toDataURL("image/webp", 0.9);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}

/** Shared server: the person's profile picture (server/avatars.ts): the sign-in account's picture, one of their own,
 *  or the initial. Everyone sees it next to the person's tasks and messages. */
export function ProfilePictureField({ onSaved }: { onSaved: (m: string) => void }) {
  const tr = useT();
  const [pic, setPic] = useState<ProfilePicture | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    api.profilePicture().then(setPic).catch(() => setPic({ mode: "initials", sso: false }));
  }, []);
  const save = async (body: Parameters<typeof api.setProfilePicture>[0], done: string) => {
    setBusy(true);
    try {
      setPic(await api.setProfilePicture(body));
      onSaved(done);
    } catch (e) {
      onSaved((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      await save({ data: await squarePicture(file) }, tr("Profile picture saved"));
    } catch (e) {
      onSaved((e as Error).message || tr("Not a picture"));
    }
  };
  return (
    <SetRow label={tr("Profile picture")} tip={tr("Everyone on this server sees it next to your tasks and messages. Without a picture they see your initial.")}>
      <span className="pp-now">
        <Avatar person={myId()} size={28} />
      </span>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => void upload(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
      <Button size="sm" variant="outline" disabled={busy || !pic} onClick={() => fileRef.current?.click()} tip={tr("Choose a picture from this device")}>
        {tr("Upload…")}
      </Button>
      {pic?.sso && pic.mode !== "sso" && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save({ mode: "sso" }, tr("Using the picture of your sign-in account"))} tip={tr("The picture of the account you sign in with (Google or GitHub)")}>
          {tr("Use account picture")}
        </Button>
      )}
    </SetRow>
  );
}

export function NameField({ onSaved }: { onSaved: (m: string) => void }) {
  const tr = useT();
  const [name, setName] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setName(s.name);
        setSaved(s.name);
      })
      .catch(() => setName(""));
  }, []);
  const save = () => {
    const n = (name ?? "").trim();
    if (!n || n === saved) return;
    api
      .saveSettings({ name: n })
      .then(() => {
        setSaved(n);
        onSaved(tr("Agents call you {name} from their next turn.", { name: n }));
      })
      .catch((e) => onSaved((e as Error).message));
  };
  return (
    <SetRow label={tr("Your name")}>
      <Input
        className="set-input"
        value={name ?? ""}
        disabled={name === null}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        spellCheck={false}
        aria-label={tr("Your name")}
      />
    </SetRow>
  );
}
