// A secret's name that opens it on Settings › Secrets (docs/secrets.md): Connectors rows and AI models provider cards
// name the key they use with it. openSecret() asks App to show the page; the page takes the pending id when it loads.
import { useT } from "./i18n.ts";
import { Button } from "./ui.tsx";

export const OPEN_SECRET = "td:open-secret";
let pending: string | null = null;

/** Opens Settings › Secrets, on this secret when given (`service/name`, or a bare name of the kit's own service). */
export function openSecret(id?: string) {
  pending = !id ? null : id.includes("/") ? id : `taskdesk/${id}`;
  window.dispatchEvent(new CustomEvent(OPEN_SECRET, { detail: pending }));
}
/** The secret to open, once (Secrets page). */
export function takePendingSecret(): string | null {
  const p = pending;
  pending = null;
  return p;
}

/** A key's name (or, without one, the page) that opens Settings › Secrets. */
export function SecretLink({ name, service = "taskdesk", label }: { name?: string; service?: string; label?: string }) {
  const tr = useT();
  return (
    <Button variant="ghost" size="sm" className="secret-link" onClick={() => openSecret(name ? `${service}/${name}` : undefined)} tip={tr("Open in Settings › Secrets · G K")}>
      {label ?? tr("Key")} {name && <span className="mono">{name}</span>} ›
    </Button>
  );
}
