// Settings › Secrets' list (Secrets.tsx), pure: which part a secret is in, the order, the filter. Tests: secretlist.test.ts.
import type { SecretRow, SecretUse } from "./api.ts";
import { CATALOG } from "./connectorCatalog.ts";

/** Which part of the list a secret is in. */
export function partOf(r: Pick<SecretRow, "missing" | "check" | "serverCannot" | "conflict" | "usedBy">): "needs" | "used" | "agents" {
  if (r.missing || r.check?.ok === false || r.serverCannot || r.conflict) return "needs";
  return r.usedBy.length ? "used" : "agents";
}
/** The list in its order: what needs you, then in use, then agents and scripts; by name within each. */
export function sortSecrets<T extends Pick<SecretRow, "missing" | "check" | "serverCannot" | "conflict" | "usedBy" | "name" | "service">>(rows: T[]): T[] {
  const rank = { needs: 0, used: 1, agents: 2 };
  return [...rows].sort((a, b) => rank[partOf(a)] - rank[partOf(b)] || (a.service === "taskdesk" ? 0 : 1) - (b.service === "taskdesk" ? 0 : 1) || a.name.localeCompare(b.name));
}
/** The filter: name, title, service and what uses it. */
export function matches(r: Pick<SecretRow, "name" | "title" | "service" | "usedBy">, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [r.name, r.title, r.service, ...r.usedBy.map((u) => u.label)].some((x) => x.toLowerCase().includes(s));
}
/** What a "Used by" entry says, in the person's language; connectors by their catalog title (HubSpot, not hubspot). */
export function usedLabel(u: Pick<SecretUse, "kind" | "label" | "id">, tr: (k: string, v?: Record<string, string | number>) => string): string {
  const m = /^(.*) (connector|model provider|agent)$/.exec(u.label);
  if (u.kind === "connector") {
    const name = CATALOG.find((e) => e.id === u.id)?.title ?? m?.[1] ?? u.label;
    return tr("{name} connector", { name });
  }
  if (m && u.kind === "provider") return tr("{name} model provider", { name: m[1] });
  if (m && u.kind === "agent") return tr("{name} agent", { name: m[1] });
  const at = /^(Voice|Messengers) › (.*)$/.exec(u.label);
  return at ? `${tr(at[1])} › ${at[2]}` : u.label;
}
