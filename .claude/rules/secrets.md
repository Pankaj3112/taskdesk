---
paths:
  - "server/secrets.ts"
  - "server/kitlink.ts"
  - "server/secretmigrate.ts"
  - "server/secretusage.ts"
  - "server/routes/secrets.ts"
  - "kit/lib/secrets.mjs"
  - "kit/lib/vaultlink.mjs"
  - "server/secrets.test.ts"
  - "kit/test/vaultlink.test.mjs"
  - "web/Secrets.tsx"
  - "web/secretlist.ts"
  - "web/secretlink.tsx"
  - "web/css/secrets-page.css"
---

Secrets (Settings › Secrets, docs/secrets.md): keys for programs and agents are vault items of kind `secret` in the person's vaults "Keys", "Keys (asks you)", "Keys (never for agents)" (`server/pwstore.ts`; levels as for passwords).

- One reader per side: the service `serverSecret(person, name)` (Fills at once only; providers, voice, messengers), the kit `readValue` (vaults over loopback `/kitapi/secret/*` with the person's kit key, `server/kitlink.ts`; "Asks you" per task through `TASKDESK_TASK` plus the session's `TASKDESK_TASK_KEY` (`mcpTokenFor`) and a login grant of kind `secret`, `requestSecret` in `server/sitelogins.ts`). Never read a key file, the Keychain or `TASKDESK_SECRET_*` directly in new code: older stores are read only through `oldSecret` until `OLD_STORES_UNTIL` (2027-06-30), then removed.
- The service process never calls its own `/kitapi` (`setLocalOnly(true)` at import of secrets.ts: deadlock otherwise).
- Listing never reads values (`exists`, `listItems`, `checkable` from the server): a read of an "Asks you" key would ask the person and note a use.
- Kit link: `TASKDESK_KIT_VAULT` in the kit's own store (never in the vaults, never listed, never moved), its hash in `<data>/kit-links.json`, checked (key and address) at once at every start. Only port 5270 hands it out (`linksAllowed`; `TASKDESK_KIT_LINK=on|off`). Kit API answers carry `kitapi: 1`; anything else (no answer, 404, an older Taskdesk) is "not linked". No kit call deletes a secret.
- Old copies: never read for a key above "Fills at once", `replaced`, archived or `conflict` (the kit's guards, `vault-state.json`, kept while the service is down), and deleted (except a conflict's): `forgetOldCopy` in `secretmigrate.ts` (same user: `dropLocalCopy`; shared server: `taskdesk secret tidy`). No `TASKDESK_KIT_VAULT=off`.
- Own services (`OWN` in `kit/lib/secrets.mjs`, `OWN_SERVICES` on the server, incl. `taskdesk-claude-tokens`) never become secrets; `startSecretMoves` purges ones an earlier move put there. A Mac lists Keychain services from `secrets-meta.json`, not every app's items.
- The move (`secretmigrate.ts`): idempotent, per key, failed ones again at the next start; the server's copies first, another value for a name is a `conflict` note (needs the person), never silently kept; a key deleted in the vaults (archived) is never brought back from an old copy (`archivedSecretOf(person, service, name)`, mind the order). No exception lists.
- Secrets never reach the phones' vault payloads (`phoneVaultsOf`) or website `itemsOf`.
- Messenger tokens: `MESSENGER_KEYS` in `server/channels.ts`; `secret.json` keeps the rest.
- Tests: `server/secrets.test.ts`, `kit/test/vaultlink.test.mjs`; `server/modelready.test.ts` runs the apiKeyHelper through a real kit link.
- UI: `web/Secrets.tsx` (G K; list logic `web/secretlist.ts`, tested), links back from Connectors and AI models with `SecretLink` (`web/secretlink.tsx`). The shared count is `GET /api/secrets/needs` (`needsOf`: the page's own needs, connectors, a total with a connector's missing key once); a key change and the move refresh the connectors' state first. A model provider's readiness check notes the key's check (`noteSecretCheck`): one result on both pages. Phones: a read-only pointer only.
