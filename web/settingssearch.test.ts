import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { catalogEntries, hitWhere, markParts, searchSettings, settingsRows, SETTINGS_INDEX, type SearchCtx } from "./settingssearch.ts";
import { englishOf } from "./i18n.ts";
import type { SettingsId } from "./Settings.tsx";

const SECTIONS: { id: SettingsId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "behavior", label: "Behavior" },
  { id: "care", label: "Care" },
  { id: "accounts", label: "Models" },
  { id: "places", label: "Places" },
  { id: "usage", label: "Usage" },
  { id: "load", label: "Load" },
  { id: "logins", label: "Connectors" },
  { id: "folders", label: "Per folder" },
  { id: "passwords", label: "Passwords" },
  { id: "secrets", label: "Secrets" },
  { id: "mac", label: "Your computer" },
  { id: "phone", label: "Phone app" },
  { id: "chats", label: "Personal assistant" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "telegram", label: "Telegram" },
  { id: "browser", label: "Server browser" },
];
const SERVER: SearchCtx = { server: true, mp: true, electron: true };
const rows = settingsRows(SECTIONS, SERVER, catalogEntries(true));
const first = (q: string) => searchSettings(q, rows)[0];

test("a row's own words find it first", () => {
  assert.equal(first("voice")?.label, "Voice input");
  assert.equal(first("shortcut hints")?.label, "Shortcut hints");
  assert.equal(first("sound")?.label, "Sound when a task needs you");
  assert.equal(first("channel")?.label, "Channel");
  assert.equal(first("update auto")?.label, "Update automatically");
});

test("a section's name finds the section first", () => {
  assert.deepEqual([first("usage")?.label, first("usage")?.isSection], ["Usage", true]);
  assert.equal(first("whatsapp")?.isSection, true);
});

test("other words people type find the row", () => {
  assert.equal(first("microphone")?.label, "Voice input");
  assert.equal(first("dictation")?.label, "Voice input");
  assert.equal(first("hotkeys")?.label, "Keyboard shortcuts");
  assert.equal(first("gemini")?.label, "Google Antigravity");
  assert.equal(first("bitwarden")?.section, "passwords");
  assert.equal(first("touch id")?.label, "Computer guard");
});

test("typos still find it", () => {
  assert.equal(first("notifcations")?.label, "Notifications");
  assert.equal(first("shrotcut")?.label, "Shortcut hints");
  assert.equal(first("whatsap")?.label, "WhatsApp");
});

test("connectors of the catalog are found by name", () => {
  const h = first("slack");
  assert.equal(h?.label, "Slack");
  assert.equal(h?.section, "logins");
  assert.equal(settingsRows(SECTIONS.concat({ id: "connectors", label: "Connectors per folder" }), { server: false, mp: false, electron: true }, catalogEntries(false)).find((r) => r.label === "Slack")?.section, "connectors");
});

test("every typed word must fit; nothing found is empty", () => {
  assert.deepEqual(searchSettings("voice zebra", rows), []);
  assert.deepEqual(searchSettings("   ", rows), []);
});

test("rows of a section or a mode not shown here stay out", () => {
  const mac = settingsRows(SECTIONS.filter((s) => s.id !== "passwords"), { server: false, mp: false, electron: false });
  assert.ok(!mac.some((r) => r.section === "passwords"));
  assert.ok(!mac.some((r) => r.label === "Only my tasks"));
  assert.ok(mac.some((r) => r.label === "Keep the computer awake while tasks work"));
  assert.ok(!rows.some((r) => r.label === "Keep the computer awake while tasks work"));
});

test("markParts marks what was typed, at a word's start first", () => {
  assert.deepEqual(markParts("Voice input", "inp"), [["Voice ", false], ["inp", true], ["ut", false]]);
  assert.deepEqual(markParts("Show Bots", ""), [["Show Bots", false]]);
});

test("every fixed label of a settings row in web/ is in the index", () => {
  const known = new Set(SETTINGS_INDEX.flatMap((e) => [e.label, e.find ?? ""]));
  // Placeholders and lines that only show a state, not a setting.
  const skip = new Set(["Loading…", "None yet", "No vault yet", "None connected", "Not set up yet", "Why it waits", "Why", "Newest", "Updates", "How", "None", ""]);
  const missing: string[] = [];
  for (const f of readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".tsx"))) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    // A plain label="…" or a translated one, label={tr("…")} / label={t("…")} (web/i18n.ts: the English text is the key).
    for (const m of src.matchAll(/<(?:SetRow|SetSwitch|SetGroup|SetTitle)\b[^>]*?\b(?:label|title)=(?:"([^"]*)"|\{\s*(?:tr|t)\(\s*(["'])((?:(?!\2)[^\\])*)\2\s*[,)])/g)) {
      const label = englishOf(m[1] ?? m[3] ?? "");
      // A label with {name} in it is no fixed label (it was a template before the translation).
      if (!/\{\w+\}/.test(label) && !skip.has(label) && !known.has(label) && !SECTIONS.some((s) => s.label === label)) missing.push(`${f}: ${label}`);
    }
  }
  assert.deepEqual(missing, [], "add these rows to SETTINGS_INDEX in web/settingssearch.ts (or to skip here when they are no setting)");
});

test("a word inside another word of the other words does not count (voice ≠ invoices)", () => {
  assert.ok(!searchSettings("voice", rows).some((h) => h.label === "Stripe"));
});

test("a hit's place names each part once", () => {
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Features", group: "Features", label: "Passwords" }), "Features");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Passwords", group: "Passwords", label: "Your vaults" }), "Passwords");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Passwords", group: "More", label: "Cards" }), "Passwords › More");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "General", group: "Updates", label: "Updates" }), "General");
  assert.equal(hitWhere({ isSection: true, sectionLabel: "Care", label: "Care" }), "Section");
});

test("load and upgrade words find Settings › Load", () => {
  assert.equal(first("load")?.section, "load");
  assert.equal(first("upgrade server")?.section, "load");
});

test("key and token words find Settings › Secrets", () => {
  assert.ok(searchSettings("api key", rows).slice(0, 3).some((h) => h.section === "secrets"));
  assert.equal(searchSettings("secrets", rows)[0]?.section, "secrets");
  assert.ok(searchSettings("bot token", rows).some((h) => h.section === "secrets"));
});
