export const LINK_NAME: 'TASKDESK_KIT_VAULT';
export function parseLink(raw: string | null | undefined): { url: string; key: string } | null;
export function callLink(link: { url: string; key: string }, path: string, opts?: { method?: string; body?: unknown; timeoutMs?: number; run?: unknown }): { status: number; body: any };
