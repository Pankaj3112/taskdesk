---
paths:
  - "server/pwstore.ts"
  - "server/pwimport.ts"
  - "server/pwsplit.ts"
  - "server/routes/passwords.ts"
  - "web/PasswordVaults.tsx"
  - "android/app/src/main/java/dev/taskdesk/mobile/autofill/SaveActivity.kt"
  - "ios/TaskdeskAutoFill/**"
  - "ios/Taskdesk/Passkeys.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/autofill/PasskeyActivity.kt"
  - "android/app/src/main/java/dev/taskdesk/mobile/vault/Passkeys.kt"
  - "server/webauthn.ts"
  - "server/passkey.cases.json"
  - "ios/Taskdesk/PasswordCodes.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/autofill/AddCodeActivity.kt"
  - "server/pwstore.test.ts"
  - "server/computerkey.ts"
  - "server/computerkey.test.ts"
  - "server/pwimport.test.ts"
  - "server/pwsplit.test.ts"
---

Taskdesk's own password manager (docs/passwords.md, the default way): `server/pwstore.ts` (vaults with a level each: free, approval, never; every secret field sealed to the vault's public key, the private key is the vault's `tdv_` token, kept by the level: service-only store, sealed to the phone/Mac for `release`, or only for `keep`; free and approval vaults are website-login vaults of manager `taskdesk`, so login_fill, card_fill and the approvals work unchanged; agents' `login_change` on these vaults runs at once with history and archive), `server/pwimport.ts` (export files of 1Password, Bitwarden, Chrome, Firefox, Apple, LastPass, Dashlane, KeePass, Proton Pass, NordPass, Keeper, Enpass, RoboForm), `server/routes/passwords.ts` (also imports an export file straight from the paired computer, `macPath`, so agents need no file picker; `POST /api/passwords/move-many`, person-only, moves selected banking/shopping/card items suggested by `server/pwsplit.ts` out of a `free` vault into an existing or newly created protected vault in one confirmed step; once both vaults are written, a failed refresh of the derived site-logins index is only logged, and the route deletes a new vault on error only while it is still empty, so a move never loses items, test in `server/pwsplit.test.ts`), `web/PasswordVaults.tsx` (Settings › Passwords, top; offers the guided split right after importing into a `free` vault and inside open `free` vaults). Connected free vaults can be copied in and kept in sync (6 h). The phone apps save logins from other apps into these vaults (Android autofill save + Credential Manager create, `autofill/SaveActivity.kt`; iPhone `ASSavePasswordRequest` from iOS 26.2 in `ios/TaskdeskAutoFill`), sealed on the phone after the approval, through `putSealedItem` (docs/passwords.md "Saving from other apps"). Passkeys too (docs/passwords.md "Passkeys"): item kind `passkey` with one sealed `passkey` field, made and signed only on the phones (iPhone `ProvidesPasskeys` in `ios/TaskdeskAutoFill` + `ios/Taskdesk/Passkeys.swift`; Android Credential Manager `autofill/PasskeyActivity.kt` + `vault/Passkeys.kt`, origins from privileged browsers or the site's Digital Asset Links); `server/webauthn.ts` is the reference and `server/passkey.cases.json` the vectors both phones match; agents never touch them. Both are verification-code apps too (docs/passwords.md "Verification codes"): otpauth:// links and QR codes go into a login's `otp` field the same sealed way (iPhone `AddCodeSheet` in `ios/Taskdesk/PasswordCodes.swift`, Android `autofill/AddCodeActivity.kt`), and the iPhone's extension fills codes (`ProvidesOneTimeCodes`, iOS 18+) and long-press AutoFill text (`ProvidesTextToInsert`). Tests `server/pwstore.test.ts`, `server/pwimport.test.ts`. Devices (docs/logins.md "Devices"): the phone and the computer each hold the vaults' keys on their own (`keep`/`keepMac`, `sealed`/`sealedMac`); Settings › Passwords › Your devices sets up the computer (`server/computerkey.ts`, `registerComputerKey`, the person's click only), and linking gives each device the other's vaults (the phone seals its copies at the pairing, the computer its own after Touch ID, `shareToPhone`, `logins-share`); tests `server/computerkey.test.ts`. A key bound to the signed helper (docs/logins.md "Bound to the signed helper") approves without the Computer guard; "Bind key" (C) swaps a key of before for a bound one (`computerCanBind`, `onlyHere`).

See also (notes that name the same files; read them before you change shared rules): `http-server-routes`, `android-app`.
- Kind `secret` (Settings › Secrets, `.claude/rules/secrets.md`): left out of `itemsOf`, `phoneVaultsOf` and agent changes; `openSecretValue`, `secretValuesWithToken`, `noteSecret`. Vault tokens on a computer: `tokenstore.ts` (`<data>/secrets`, the Keychain `taskdesk-vault` on a Mac).
