# Chrome Web Store material

- `description.md`: listing text (name, short and long description, category, links, screenshot list).
- `privacy-practices.md`: single purpose, permission justifications and data-usage answers for the dashboard's Privacy practices tab.
- `screenshots/`: 1280x800 store screenshots with demo data (`td.example.com`).
- The icon (128x128) is `../extension/icons/icon128.png`.

Build the upload: `pnpm chrome-extension:build` writes `dist/chrome-extension-<version>.zip` (the version from `manifest.json`).
The release train uploads and publishes it (`.github/workflows/chrome-store.yml`, docs/RELEASING.md "The Chrome
extension"); the listing text, screenshots and privacy answers are still edited in the developer dashboard.

After the first publish, set the store id so Taskdesk shows "Add to Chrome" and opens the confirm page directly:
`CHROME_STORE_ID` in `server/chromebridge.ts` (or `TASKDESK_CHROME_EXTENSION_ID` on a server).
