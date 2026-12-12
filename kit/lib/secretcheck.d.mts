export type Check = { what: string; url: string; auth: string; method?: string; body?: string; slack?: boolean; forbiddenOk?: boolean; restrictedOk?: boolean };
export function checkFor(service: string, name: string, value: string, file?: Record<string, unknown>): Check | null;
export function headersFor(c: Check, value: string): Record<string, string>;
