// Search in Settings (the box above the sections, / or ⌘F there; and ⌘K): every row of every section, not only the
// section names. The index is written by hand (a section's rows only exist while it is open), with the words people
// type for a row that are not in its label ("dark", "sleep", "api key"). settingssearch.test.ts checks that every
// fixed label of a SetRow / SetSwitch / SetGroup / SetTitle in web/ is in the index, so a new row cannot be left out.
// Pure: App gives the sections shown here and what this app is (server, several people, desktop app).
import { CATALOG } from "./connectorCatalog.ts";
import type { SettingsId } from "./Settings.tsx";
import { t } from "./i18n.ts";

/** Where a row shows: only on a server, only on a Mac's own service, only with several people, only alone, only in the desktop app. */
export type Only = "server" | "mac" | "mp" | "single" | "electron";
export type SettingsEntry = {
  section: SettingsId;
  label: string;
  /** The block it sits in (shown under the label in the results). */
  group?: string;
  /** Other words people search for. */
  words?: string;
  /** The text to find on the page when it differs from the label (a word that changes, like the computer's name). */
  find?: string;
  only?: Only[];
};
export type SearchCtx = { server: boolean; mp: boolean; electron: boolean };
export type SettingsHit = { key: string; section: SettingsId; sectionLabel: string; label: string; group?: string; find: string; score: number; isSection: boolean };

/** Words for a whole section, so "claude" finds Models and "phone" finds Phone app before its rows. */
const SECTION_WORDS: Partial<Record<SettingsId, string>> = {
  general: "version update about name account help",
  behavior: "preferences options how taskdesk acts",
  features: "modules side products turn on off inbox assistant messengers passwords vaults",
  people: "people team members users add person invite colleague teammate join admin login",
  care: "health repair failures nightly updates server updates self heal maintenance bug report issue feedback idea github problem",
  accounts: "claude anthropic login subscription models providers api key llm ai",
  providers: "claude anthropic models providers",
  import: "import move bring setup from my computer connectors keys memory rules claude.md git export-to migrate",
  places: "where agents run machines ssh hosts remote network devices join",
  usage: "cost spend limits tokens price money billing",
  load: "cpu memory ram disk busy slow server size upgrade bigger cores capacity performance history",
  logins: "connectors integrations mcp tools sign in keys apps services",
  connectors: "connectors integrations mcp tools folder apps services",
  folders: "connectors per folder project mcp",
  passwords: "passwords vaults 1password bitwarden keepass logins credentials cards",
  secrets: "secrets keys api key tokens token oauth client env environment variables credentials bot token app password",
  github: "github git gh sign in repositories repos app",
  mac: "computer mac laptop desktop pc pair run commands",
  phone: "iphone android mobile phone app pair qr",
  chats: "personal assistant chat apps messengers whatsapp telegram slack discord email channel",
  whatsapp: "whatsapp chat messages number assistant",
  telegram: "telegram bot chat messages messenger assistant botfather",
  slack: "slack app workspace direct message chat messenger assistant",
  discord: "discord bot server direct message chat messenger assistant",
  email: "email mail mailbox imap smtp gmail icloud app password assistant",
  browser: "browser chrome live view server browser",
  webhooks: "webhooks incoming webhook trigger url token ci sentry form funnel api post",
  memory: "memory remember notes forget facts what agents know",
};

// The labels stay English here (the keys of web/i18n.ts); settingsRows shows them in the person's language.
export const SETTINGS_INDEX: SettingsEntry[] = [
  // General
  { section: "general", label: "Your name", words: "name call me", only: ["single"] }, // i18n-ignore
  { section: "general", label: "Profile picture", words: "avatar photo picture image initials google account face", only: ["mp"] }, // i18n-ignore
  { section: "general", label: "Signed in as", words: "account user who am i admin", only: ["mp"] }, // i18n-ignore
  { section: "general", label: "Keep the computer awake while tasks work", words: "sleep awake caffeinate lid closed battery", only: ["mac"] }, // i18n-ignore
  { section: "general", label: "Also while the server runs tasks here", words: "keep awake sleep server sessions commands lid", only: ["mac"] }, // i18n-ignore
  { section: "general", label: "Also while an agent uses this computer", words: "keep awake sleep computer use cua lock lease chrome", only: ["mac"] }, // i18n-ignore
  { section: "general", label: "Version", words: "update upgrade new version reload", find: "Version" }, // i18n-ignore
  { section: "general", label: "Versions", words: "version channel stable beta edge devices phone iphone android desktop app server build which version" }, // i18n-ignore
  { section: "features", label: "Features", words: "modules side products on off" }, // i18n-ignore
  { section: "features", label: "Developer", group: "Features", words: "developer coding code git folders branches terminal changes places models compact programmer" }, // i18n-ignore
  { section: "features", label: "Inbox", group: "Features", words: "mail triage chats drafts" }, // i18n-ignore
  { section: "features", label: "Personal assistant", group: "Features", words: "whatsapp telegram slack discord email messenger chat" }, // i18n-ignore
  { section: "features", label: "Passwords", group: "Features", words: "vaults logins passkeys password manager autofill", only: ["server"] }, // i18n-ignore
  { section: "features", label: "Computer use", group: "Features", words: "cua driver apps mac computer click type accessibility screen recording permissions" }, // i18n-ignore
  { section: "care", label: "Server updates", words: "update upgrade server deploy", only: ["server"] }, // i18n-ignore
  { section: "care", label: "This server", group: "Server updates", words: "commit version server", only: ["server"] }, // i18n-ignore
  { section: "care", label: "Update now", group: "Server updates", words: "upgrade deploy install", only: ["server"] }, // i18n-ignore
  { section: "care", label: "Update automatically", group: "Server updates", words: "auto updates timer automatic", only: ["server"] }, // i18n-ignore
  { section: "care", label: "Channel", group: "Server updates", words: "update channel stable beta edge trunk release", only: ["server"] }, // i18n-ignore
  { section: "care", label: "One track", group: "Server updates", words: "track channel sync server desktop phone mobile match same stable beta edge", only: ["server"] }, // i18n-ignore
  { section: "care", label: "Channel", group: "Keeps itself healthy", words: "update channel stable beta edge trunk release", only: ["mac"] }, // i18n-ignore
  { section: "general", label: "Server", words: "server connection address connect disconnect sign out log out switch change tailscale network" }, // i18n-ignore
  { section: "general", label: "Address", group: "Server", words: "server address connect disconnect sign out log out switch change url host" }, // i18n-ignore
  { section: "general", label: "Updates", group: "Server", words: "server update version behind upgrade", only: ["server"] }, // i18n-ignore
  { section: "general", label: "Windows", words: "window layout arrange", only: ["electron"] }, // i18n-ignore
  { section: "general", label: "Private sessions, only on this computer", group: "Windows", words: "private local incognito", only: ["electron", "server"] }, // i18n-ignore
  { section: "general", label: "Help" }, // i18n-ignore
  { section: "general", label: "Keyboard shortcuts", group: "Help", words: "keys hotkeys keybindings shortcuts cheat sheet" }, // i18n-ignore
  { section: "general", label: "Bring in sessions", group: "Bring in sessions", words: "import sessions claude code codex antigravity take over move history conversations migrate" }, // i18n-ignore
  { section: "general", label: "Welcome tour", group: "Help", words: "onboarding intro tutorial start" }, // i18n-ignore
  // Behavior
  { section: "behavior", label: "Bring Taskdesk to the front when a task needs you", words: "focus raise window popup foreground", only: ["electron"] }, // i18n-ignore
  { section: "behavior", label: "Sound when a task needs you", words: "sound chime audio ding beep alert ping own custom mp3 upload" }, // i18n-ignore
  { section: "behavior", label: "Open the next task after Archive or a reminder", words: "auto next inbox flow" }, // i18n-ignore
  { section: "behavior", label: "Undo send", words: "inbox mail send delay cancel take back seconds undo window gmail" }, // i18n-ignore
  { section: "behavior", label: "Shortcut hints", words: "key hints tips keyboard" }, // i18n-ignore
  { section: "behavior", label: "Voice input", words: "mic microphone dictation speech voice messages transcribe fn" }, // i18n-ignore
  { section: "voice", label: "Voice", words: "speech to text transcription dictation whisper parakeet model mic" }, // i18n-ignore
  { section: "voice", label: "Transcribe with", words: "engine local model apple speech openai openrouter gemini google xai grok elevenlabs custom whisper server cloud off download parakeet canary api key add change check recommended better transcripts paid free" }, // i18n-ignore
  { section: "voice", label: "Free tier", words: "gemini google ai studio free key no card training" }, // i18n-ignore
  { section: "voice", label: "Silence filtering", words: "vad voice activity silero noise hallucination" }, // i18n-ignore
  { section: "voice", label: "Remove filler words", words: "um uh äh filler" }, // i18n-ignore
  { section: "voice", label: "Clean up transcripts", words: "cleanup clean-up polish punctuation ai sonnet haiku model" }, // i18n-ignore
  { section: "voice", label: "Clean-up model", words: "cleanup clean-up model sonnet haiku openrouter recommended" }, // i18n-ignore
  { section: "voice", label: "Microphone", words: "mic microphone input headset airpods usb order", find: "Voice input uses the first" }, // i18n-ignore
  { section: "voice", label: "Apple Speech", words: "apple speech mac on device local siri dictation", find: "Transcribe with" }, // i18n-ignore
  { section: "voice", label: "Test it", words: "test try record transcription check speech microphone" }, // i18n-ignore
  { section: "voice", label: "Languages", words: "language languages english german deutsch spoken dictation detect multilingual" }, // i18n-ignore
  { section: "voice", label: "Your dictionary", words: "dictionary custom words names vocabulary spelling learn corrections" }, // i18n-ignore
  { section: "voice", label: "Your snippets", words: "snippets text expansion shortcut cue saved text" }, // i18n-ignore
  { section: "behavior", label: "Show Bots", words: "bots agents hide" }, // i18n-ignore
  { section: "behavior", label: "Task names in the app's language", words: "task title name language english german deutsch rename" }, // i18n-ignore
  { section: "behavior", label: "Compact at", words: "context window compaction 400k 1m tokens compact summary" }, // i18n-ignore
  { section: "behavior", label: "Working as its own tab", words: "active needs you working tabs split list" }, // i18n-ignore
  { section: "behavior", label: "Follow-ups in the same task", words: "split new task same thread" }, // i18n-ignore
  { section: "behavior", label: "Scheduled runs decide what needs you", words: "quiet fyi bot workflow wake-up needs input notify interrupt low impact back to workflows" }, // i18n-ignore
  { section: "behavior", label: "Smart order", words: "priority sort needs you order important top rank agent" }, // i18n-ignore
  { section: "behavior", label: "Only my tasks", words: "mine everyone filter team", only: ["mp"] }, // i18n-ignore
  { section: "behavior", label: "Open links in", words: "links browser server browser this device ask", only: ["server"] }, // i18n-ignore
  // Notifications
  { section: "general", label: "Notifications", words: "browser notifications desktop alerts allow push" }, // i18n-ignore
  { section: "general", label: "This browser", group: "Notifications", words: "browser notifications desktop alerts allow", find: "This browser" }, // i18n-ignore
  { section: "general", label: "With no tab open", group: "Notifications", words: "web push notifications background closed tab phone android service worker test", find: "With no tab open" }, // i18n-ignore
  // Bug reports (in Care)
  { section: "care", label: "Bug reports", words: "bug issue feedback idea report problem" }, // i18n-ignore
  { section: "care", label: "Report a bug or share an idea", words: "bug issue feedback idea problem send" }, // i18n-ignore
  { section: "care", label: "GitHub", group: "Bug reports", words: "github sign in login star gh" }, // i18n-ignore
  { section: "care", label: "Offer a report when Taskdesk hits an error", words: "error crash automatic report" }, // i18n-ignore
  // Care (docs/care.md)
  { section: "care", label: "Keeps itself healthy", words: "care health self heal repair maintenance" }, // i18n-ignore
  { section: "care", label: "Version", words: "version build number about release desktop app server which version" }, // i18n-ignore
  { section: "care", label: "Repair failures at once", words: "repair fix failed run gate paused stuck bot" }, // i18n-ignore
  { section: "care", label: "Nightly care", words: "nightly retro night maintenance update check" }, // i18n-ignore
  { section: "care", label: "Report problems in Taskdesk", words: "report upstream github issue pull request pr bug automatic" }, // i18n-ignore
  { section: "care", label: "Last nightly run", words: "nightly last run summary" }, // i18n-ignore
  { section: "care", label: "Show all reported bugs", words: "your sent reports history status list" }, // i18n-ignore
  { section: "care", label: "Reported bugs", words: "your sent reports history status list" }, // i18n-ignore
  // Models (accounts)
  { section: "accounts", label: "AI models", words: "models providers accounts page", find: "AI models" }, // i18n-ignore
  { section: "accounts", label: "Preferred AI model", words: "new tasks use default model opus sonnet haiku fable choose model" }, // i18n-ignore
  { section: "accounts", label: "Automatic leans to", words: "automatic auto routing cheaper faster quality" }, // i18n-ignore
  { section: "accounts", label: "Your subscriptions", words: "subscriptions order next one most room left usage fallback limit runs out claude chatgpt codex google antigravity" }, // i18n-ignore
  { section: "accounts", label: "Claude accounts", words: "claude anthropic account login subscription max pro plan usage limit switch", find: "Claude" }, // i18n-ignore
  { section: "accounts", label: "Add a provider", words: "add provider model api key agent acp coding agent sign in login wizard", find: "Add provider" }, // i18n-ignore
  { section: "accounts", label: "Add a Claude account", words: "add claude account new email sign in browser second another", find: "Add a Claude account" }, // i18n-ignore
  { section: "accounts", label: "Get more usage", words: "fable weekly limit extra usage reset limits credits buy more usage claude.ai out of usage limited", find: "Claude" }, // i18n-ignore
  { section: "accounts", label: "Google Antigravity", group: "Providers", words: "gemini google agy antigravity", find: "Google" }, // i18n-ignore
  { section: "accounts", label: "OpenAI Codex", group: "Providers", words: "openai codex gpt chatgpt", find: "OpenAI" }, // i18n-ignore
  { section: "accounts", label: "OpenRouter", group: "Providers", words: "openrouter open models api key", find: "Open source" }, // i18n-ignore
  { section: "accounts", label: "Ollama and LM Studio", group: "Providers", words: "ollama lm studio local models offline llama", find: "Open source" }, // i18n-ignore
  { section: "accounts", label: "Custom endpoint", group: "Providers", words: "custom anthropic compatible endpoint base url proxy", find: "Add" }, // i18n-ignore
  // Places
  { section: "places", label: "Places", words: "where agents run ssh machine host add a place default" }, // i18n-ignore
  // Memory
  { section: "memory", label: "Memory", words: "remember notes facts what agents know about me" }, // i18n-ignore
  { section: "memory", label: "How agents remember", words: "mode taskdesk memory native own off claude code codex antigravity" }, // i18n-ignore
  { section: "memory", label: "Notes", words: "search edit forget import claude code memory" }, // i18n-ignore
  { section: "memory", label: "To tidy", words: "duplicates clean up lint stale" }, // i18n-ignore
  { section: "memory", label: "New note", words: "add remember write note" }, // i18n-ignore
  { section: "memory", label: "Trash", words: "restore forgotten deleted undo" }, // i18n-ignore
  // Usage
  { section: "usage", label: "Per person", words: "people team cost", only: ["mp"] }, // i18n-ignore
  { section: "usage", label: "Limits", words: "reset resets 5 hour week weekly limit when until time claude account remaining left", find: "Limits" }, // i18n-ignore
  { section: "usage", label: "Paid per use", words: "api cost paid money spend" }, // i18n-ignore
  { section: "usage", label: "Subscriptions", words: "plan subscription max pro price set plan", find: "Subscriptions" }, // i18n-ignore
  { section: "usage", label: "Per kind", words: "tasks workflows subagents orchestrator" }, // i18n-ignore
  { section: "usage", label: "Per category", words: "coding ops research category" }, // i18n-ignore
  { section: "usage", label: "Why the limits fill fast", words: "limits why usage high context cache" }, // i18n-ignore
  { section: "usage", label: "What the cost pays for", words: "cache read write output input night" }, // i18n-ignore
  { section: "load", label: "CPU and memory", words: "cpu memory ram chart busy limit history upgrade size" }, // i18n-ignore
  { section: "usage", label: "Top tasks", words: "expensive biggest tasks" }, // i18n-ignore
  // Connectors (several people: one page)
  { section: "logins", label: "Add a connector", words: "add search connect url mcp integration", find: "Add a connector", only: ["mp"] }, // i18n-ignore
  { section: "logins", label: "Browser logins", group: "Connectors", words: "oauth sign in again login broken", only: ["mp"] }, // i18n-ignore
  { section: "logins", label: "API keys", group: "Connectors", words: "key replace key token secret", only: ["mp"] }, // i18n-ignore
  { section: "logins", label: "Google and Microsoft accounts", group: "Connectors", words: "gmail outlook calendar drive google microsoft", only: ["mp"] }, // i18n-ignore
  { section: "logins", label: "Protected", group: "Connectors", words: "protected phone approval face id", only: ["mp"] }, // i18n-ignore
  { section: "logins", label: "Other keys", group: "Connectors", words: "secrets env keys key store scripts deploys", only: ["mp"] }, // i18n-ignore
  { section: "folders", label: "Per folder", words: "connectors per folder project", only: ["mp"] }, // i18n-ignore
  { section: "connectors", label: "Per folder", group: "Connectors per folder", words: "connectors per folder project", only: ["single"] }, // i18n-ignore
  // GitHub (the sign-in and its GitHub App)
  { section: "github", label: "Signed in", words: "github sign in login gh git account" }, // i18n-ignore
  { section: "github", label: "GitHub App", words: "github app taskdesk agents installation" }, // i18n-ignore
  { section: "github", label: "Repositories", words: "github repos pick install access" }, // i18n-ignore
  { section: "github", label: "Use your own GitHub App", words: "own github app self host self-hosted client id slug device flow" }, // i18n-ignore
  { section: "github", label: "App slug", group: "Use your own GitHub App", words: "github app slug name" }, // i18n-ignore
  { section: "github", label: "Client ID", group: "Use your own GitHub App", words: "github app client id iv23 oauth" }, // i18n-ignore
  { section: "github", label: "Back to Taskdesk Agents", group: "Use your own GitHub App", words: "default reset github app" }, // i18n-ignore
  // Passwords (server)
  { section: "passwords", label: "Your devices", group: "Passwords", words: "devices phone computer mac key link linked set up this computer approve", find: "Your devices", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "This computer", group: "Your devices", words: "computer mac set up passwords vaults key secure enclave device", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Phone", group: "Your devices", words: "phone iphone android face id passwords vaults key", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Your vaults", group: "Passwords", words: "vault new vault level free approval never", find: "Passwords", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Import passwords", group: "Passwords", words: "import export file csv 1password bitwarden chrome firefox apple lastpass dashlane keepass proton nordpass keeper enpass roboform", find: "Where each app exports", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Copy a connected vault in", words: "copy sync connected vault", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Connect a vault that fills at once", group: "Passwords", words: "1password bitwarden vaultwarden keepassxc password manager service account token connect free", find: "Connected password managers", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Connected password managers", group: "Passwords", words: "1password bitwarden keepassxc connected vaults", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "More", group: "Passwords", words: "more options", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Keys for agents and programs", group: "Your vaults", words: "keys api tokens secrets vault", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Vaults that ask you each time, and cards", group: "More", words: "on request approval credit card payment", only: ["server"] }, // i18n-ignore
  { section: "passwords", label: "Sites with “Sign in with Google”", group: "More", words: "google sign in sso microsoft apple", only: ["server"] }, // i18n-ignore
  // Secrets (every mode)
  { section: "secrets", label: "New secret", words: "add key token api key store save new", find: "New secret" }, // i18n-ignore
  { section: "secrets", label: "Needs you", group: "Secrets", words: "missing key failed check broken no value", find: "Needs you" }, // i18n-ignore
  { section: "secrets", label: "Level", group: "Secrets", words: "fills at once asks you never for agents approval protect", find: "Level" }, // i18n-ignore
  { section: "secrets", label: "Used by", group: "Secrets", words: "connector provider model voice messenger which uses", find: "Used by" }, // i18n-ignore
  { section: "secrets", label: "Name for scripts", group: "Secrets", words: "taskdesk secret get env variable script command", find: "Name for scripts" }, // i18n-ignore
  // Your computer (server)
  { section: "mac", label: "Paired computers", group: "Your computer", words: "mac pc pair forget default connected offline", find: "Your computer", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Run on my computer without asking", words: "auto approve commands run_on_mac without asking", find: "without asking", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Use my computer for tasks", words: "placement server busy prefer my computer offload", find: "for tasks", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Tasks on my computer at once", words: "limit max maximum unlimited no limit how many tasks parallel computer placement", find: "at once", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Retry failed browser steps on my computer", words: "captcha bot check cloudflare fallback server browser browser_mac retry failed blocked computer pc", find: "Retry failed browser", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Closing your computer? Move its tasks here first", words: "closing lid move tasks to server leave", find: "Closing your", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Computer guard", words: "guard touch id approval face id security mac guard", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Your Chrome", group: "Your computer", words: "chrome extension browser_mac tabs bridge connect install web store add to chrome connect code pair", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Website logins", group: "Your computer", words: "approve logins touch id 1password", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "What ran", words: "log history commands ran", only: ["server"] }, // i18n-ignore
  { section: "mac", label: "Import from your computer", words: "import move bring setup connectors keys memory claude.md rules git export-to migrate copy", only: ["server"] }, // i18n-ignore
  // Import from your computer
  { section: "import", label: "Connect your computer", group: "Import from your computer", words: "pair desktop app connect", only: ["server"] }, // i18n-ignore
  { section: "import", label: "Or from a terminal on your computer", group: "Import from your computer", words: "export-to ssh command line fallback", only: ["server"] }, // i18n-ignore
  { section: "import", label: "Which file, into which vault", group: "Import from your computer", words: "password export file vault csv 1pux import", only: ["server"] }, // i18n-ignore
  // Phone app
  { section: "phone", label: "Connect the phone app", words: "iphone android qr code pair connect scan testflight install", find: "Phone app" }, // i18n-ignore
  // People (People.tsx, admins of a shared server)
  { section: "people", label: "People", words: "people team members users list", only: ["mp"] }, // i18n-ignore
  { section: "people", label: "Tailscale login", words: "login email sign in new person", only: ["mp"] }, // i18n-ignore
  { section: "people", label: "Admin", words: "admin new person may manage people accounts", only: ["mp"] }, // i18n-ignore
  { section: "people", label: "Add a person", words: "invite new user teammate colleague member join code login tailscale", only: ["mp"] }, // i18n-ignore
  { section: "people", label: "People on this server", words: "users members team admins list", only: ["mp"] }, // i18n-ignore
  // Taskdesk network
  { section: "places", label: "Add a device", group: "Taskdesk network", words: "join code add computer add phone", find: "Taskdesk network" }, // i18n-ignore
  { section: "places", label: "My devices", words: "devices network remove" }, // i18n-ignore
  { section: "places", label: "SSH over the Taskdesk network", words: "ssh port 22 lockdown mesh terminal" }, // i18n-ignore
  { section: "places", label: "Shared links", words: "share links port preview network" }, // i18n-ignore
  // Telegram (Messenger.tsx)
  { section: "telegram", label: "Connect a bot", words: "telegram bot token botfather connect", find: "Connect a bot" }, // i18n-ignore
  { section: "telegram", label: "Bot token", group: "Connect a bot", words: "token key botfather" }, // i18n-ignore
  { section: "telegram", label: "Bot", words: "telegram bot connected disconnect" }, // i18n-ignore
  { section: "telegram", label: "Link your account", words: "link code telegram account start" }, // i18n-ignore
  { section: "telegram", label: "Who may write to the assistant", group: "Telegram", words: "allowlist allow telegram user id" }, // i18n-ignore
  { section: "telegram", label: "Add an account by ID", group: "Who may write to the assistant", words: "telegram user id allow" }, // i18n-ignore
  { section: "telegram", label: "Privacy", group: "Telegram", words: "data privacy token log off" }, // i18n-ignore
  // Slack (Messenger.tsx)
  { section: "slack", label: "Connect a Slack app", words: "slack app manifest tokens connect socket mode", find: "Connect a Slack app" }, // i18n-ignore
  { section: "slack", label: "Bot token", group: "Connect a Slack app", words: "xoxb bot user oauth token install" }, // i18n-ignore
  { section: "slack", label: "App-level token", group: "Connect a Slack app", words: "xapp app level token connections write socket" }, // i18n-ignore
  { section: "slack", label: "App", words: "slack app workspace connected disconnect" }, // i18n-ignore
  { section: "slack", label: "Link your account", words: "link code slack account direct message" }, // i18n-ignore
  { section: "slack", label: "Who may write to the assistant", group: "Slack", words: "allowlist allow slack member id" }, // i18n-ignore
  { section: "slack", label: "Add an account by ID", group: "Who may write to the assistant", words: "slack member id allow" }, // i18n-ignore
  { section: "slack", label: "Privacy", group: "Slack", words: "data privacy token log off" }, // i18n-ignore
  { section: "discord", label: "Connect a Discord bot", words: "discord bot developer portal application token connect", find: "Connect a Discord bot" }, // i18n-ignore
  { section: "discord", label: "Bot token", group: "Connect a Discord bot", words: "discord bot token reset copy" }, // i18n-ignore
  { section: "discord", label: "Bot", words: "discord bot connected disconnect" }, // i18n-ignore
  { section: "discord", label: "Link your account", words: "link code discord account direct message server invite add" }, // i18n-ignore
  { section: "discord", label: "Who may write to the assistant", group: "Discord", words: "allowlist allow discord user id" }, // i18n-ignore
  { section: "discord", label: "Add an account by ID", group: "Who may write to the assistant", words: "discord user id developer mode allow" }, // i18n-ignore
  { section: "discord", label: "Privacy", group: "Discord", words: "data privacy token log off" }, // i18n-ignore
  { section: "email", label: "Connect a mailbox", words: "email mailbox imap smtp gmail icloud fastmail connect", find: "Connect a mailbox" }, // i18n-ignore
  { section: "email", label: "Mailbox address", group: "Connect a mailbox", words: "email address agent mailbox" }, // i18n-ignore
  { section: "email", label: "App password", group: "Connect a mailbox", words: "app password mail program security" }, // i18n-ignore
  { section: "email", label: "IMAP server", group: "Connect a mailbox", words: "imap server host port incoming" }, // i18n-ignore
  { section: "email", label: "SMTP server", group: "Connect a mailbox", words: "smtp server host port outgoing" }, // i18n-ignore
  { section: "email", label: "Mailbox", words: "mailbox connected disconnect email" }, // i18n-ignore
  { section: "email", label: "Link your address", group: "Email", words: "link code email address mail subject" }, // i18n-ignore
  { section: "email", label: "Who may write to the assistant", group: "Email", words: "allowlist allow email address sender" }, // i18n-ignore
  { section: "email", label: "Add an address", group: "Who may write to the assistant", words: "email address allow sender" }, // i18n-ignore
  { section: "email", label: "Privacy", group: "Email", words: "data privacy password log off" }, // i18n-ignore
  // Personal assistant
  { section: "chats", label: "Personal assistant", words: "chat apps messengers whatsapp telegram slack discord email" }, // i18n-ignore
  // WhatsApp
  { section: "whatsapp", label: "Link a number", words: "link whatsapp qr code pairing code number", find: "Link a number" }, // i18n-ignore
  { section: "whatsapp", label: "Privacy", group: "WhatsApp", words: "data privacy log stored off" }, // i18n-ignore
  { section: "whatsapp", label: "Your chat", words: "chat assistant" }, // i18n-ignore
  { section: "whatsapp", label: "Runs on the number of", group: "Your chat", words: "shared number guest invite" }, // i18n-ignore
  { section: "whatsapp", label: "Linked number", words: "linked device number unlink" }, // i18n-ignore
  { section: "whatsapp", label: "The number Taskdesk uses", group: "Linked number", words: "phone number" }, // i18n-ignore
  { section: "whatsapp", label: "Agent's folder for this chat", group: "Linked number", words: "notes folder threads" }, // i18n-ignore
  { section: "whatsapp", label: "Who may write to the assistant", words: "allowlist allow numbers contacts invite" }, // i18n-ignore
  { section: "whatsapp", label: "Add a number", group: "Who may write to the assistant", words: "allow number contact" }, // i18n-ignore
  { section: "whatsapp", label: "Share this number", words: "invite share guest code another person team", only: ["mp"] }, // i18n-ignore
  { section: "whatsapp", label: "Invite", group: "Share this number", words: "invite code guest person share", only: ["mp"] }, // i18n-ignore
  // Browser
  { section: "browser", label: "Live view", group: "Server browser", words: "watch browser sign in screen", only: ["server"] }, // i18n-ignore
  { section: "browser", label: "Taskdesk Chrome and the server", words: "chrome profile send login share", find: "Taskdesk Chrome", only: ["mac"] }, // i18n-ignore
  // Webhooks
  { section: "webhooks", label: "Webhooks", words: "incoming webhook url token ci sentry form funnel" }, // i18n-ignore
  { section: "webhooks", label: "New webhook URL", group: "Webhooks", words: "secret url token copy curl" }, // i18n-ignore
  { section: "webhooks", label: "Create webhook", group: "Webhooks", words: "add new incoming webhook token" }, // i18n-ignore
  { section: "webhooks", label: "Name", group: "Create webhook", words: "webhook label title" }, // i18n-ignore
  { section: "webhooks", label: "Default folder", group: "Create webhook", words: "cwd directory path repo" }, // i18n-ignore
  { section: "webhooks", label: "May reply to existing tasks", group: "Create webhook", words: "reply taskId existing task allowReply" }, // i18n-ignore
  { section: "webhooks", label: "Secret token", group: "Create webhook", words: "generate create token key" }, // i18n-ignore
  { section: "webhooks", label: "Active webhooks", group: "Webhooks", words: "list revoke active tokens" }, // i18n-ignore
  { section: "webhooks", label: "No incoming webhooks yet", group: "Active webhooks", words: "empty off" }, // i18n-ignore
];

/** The connectors one click adds (Connectors page): "slack" finds Slack. */
export function catalogEntries(mp: boolean): SettingsEntry[] {
  return CATALOG.map((c) => ({ section: mp ? "logins" : "connectors", label: c.title, group: "Connect a service", words: `${c.about} ${c.id} connector`, find: c.title }));
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[“”"'’`]/g, "");
const wordsOf = (s: string) => fold(s).split(/[^a-z0-9.+]+/).filter(Boolean);

/** Edit distance, stopped early above `max` (only 0, 1 or 2 matter here). */
function near(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // a swap of two letters counts as one ("notifcation", "seting")
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], (prev[j - 2] ?? 0) + 1);
      best = Math.min(best, cur[j]);
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/** How well one typed word fits a list of words: 3 a word starts with it, 2 inside a word (only where `inside`: a
 *  label, never the other words, where "voice" would find "invoices"), 1 a typo away, 0 no. */
function fit(t: string, words: string[], inside = true): number {
  let best = 0;
  for (const w of words) {
    if (w.startsWith(t)) return 3;
    if (inside && t.length >= 3 && w.includes(t)) best = Math.max(best, 2);
    else if (t.length >= 4 && w.length >= 3) {
      const typos = t.length >= 7 ? 2 : 1;
      if (near(t, w, typos) || (w.length > t.length && near(t, w.slice(0, t.length), typos))) best = Math.max(best, 1);
    }
  }
  return best;
}

type Row = { key: string; section: SettingsId; sectionLabel: string; label: string; group?: string; words?: string; find: string; isSection: boolean };

/** Every row the search may show here, the sections themselves first. */
export function settingsRows(sections: { id: SettingsId; label: string }[], ctx: SearchCtx, extra: SettingsEntry[] = []): Row[] {
  const name = new Map(sections.map((s) => [s.id, s.label]));
  const fits = (o: Only) => (o === "server" ? ctx.server : o === "mac" ? !ctx.server : o === "mp" ? ctx.mp : o === "single" ? !ctx.mp : ctx.electron);
  const rows: Row[] = sections.map((s) => ({ key: `section:${s.id}`, section: s.id, sectionLabel: s.label, label: s.label, words: SECTION_WORDS[s.id], find: "", isSection: true }));
  const seen = new Set<string>();
  for (const e of [...SETTINGS_INDEX, ...extra]) {
    const sectionLabel = name.get(e.section);
    if (!sectionLabel || (e.only && !e.only.every(fits))) continue;
    const key = `${e.section}:${e.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Shown in the person's language (web/i18n.ts); the English label stays findable through the other words.
    const label = t(e.label);
    const words = label === e.label ? e.words : `${e.words ?? ""} ${e.label}`.trim();
    rows.push({ key, section: e.section, sectionLabel, label, group: e.group && t(e.group), words, find: e.find ? t(e.find) : label, isSection: false });
  }
  return rows;
}

/** Where a hit is, under its label: "Section › Block", each name once. A block named like its section ("Features ›
 *  Features") or like the row itself says nothing twice; a section hit says "Section". `tr` shows the names in the
 *  person's language (the comparison stays on the English). */
export function hitWhere(h: Pick<SettingsHit, "isSection" | "sectionLabel" | "group" | "label">, tr: (s: string) => string = (s) => s): string {
  if (h.isSection) return tr("Section");
  const parts: string[] = [];
  for (const x of [h.sectionLabel, h.group]) if (x && x !== h.label && x !== parts[parts.length - 1]) parts.push(x);
  return parts.map((x) => tr(x)).join(" › ");
}

/** The rows that fit what was typed, best first: every typed word must fit the label, its block, its section or its
 *  other words. A label that starts with the query wins, then words at a word's start, then inside a word, then typos. */
export function searchSettings(q: string, rows: Row[], limit = 40): SettingsHit[] {
  const query = fold(q).trim();
  const typed = wordsOf(q);
  if (!typed.length) return [];
  const hits: SettingsHit[] = [];
  for (const r of rows) {
    const label = wordsOf(r.label);
    const place = wordsOf(`${r.group ?? ""} ${r.sectionLabel}`);
    const other = wordsOf(r.words ?? "");
    let score = 0;
    let ok = true;
    for (const t of typed) {
      const a = fit(t, label) * 4;
      const b = fit(t, other, false) * 2;
      const c = fit(t, place, false) * 1.5;
      const s = Math.max(a, b, c);
      if (!s) {
        ok = false;
        break;
      }
      score += s;
    }
    if (!ok) continue;
    const l = fold(r.label);
    if (l === query) score += 40;
    else if (l.startsWith(query)) score += 20;
    else if (l.includes(query)) score += 8;
    if (r.isSection) score += 6;
    hits.push({ key: r.key, section: r.section, sectionLabel: r.sectionLabel, label: r.label, group: r.group, find: r.find, score, isSection: r.isSection });
  }
  return hits.sort((a, b) => b.score - a.score || a.label.length - b.label.length).slice(0, limit);
}

/** The parts of a label to mark for what was typed: [text, marked][] (a word's start or inside a word). */
export function markParts(label: string, q: string): [string, boolean][] {
  const typed = wordsOf(q).filter((t) => t.length > 0);
  if (!typed.length) return [[label, false]];
  const f = fold(label);
  // fold() keeps one character per character for the labels we have (accents drop to their letter); if not, mark nothing
  if (f.length !== label.length) return [[label, false]];
  const on = new Array<boolean>(label.length).fill(false);
  for (const t of typed) {
    let i = f.indexOf(t);
    // prefer the start of a word
    for (let j = i; j !== -1; j = f.indexOf(t, j + 1)) {
      if (j === 0 || /[^a-z0-9]/.test(f[j - 1])) {
        i = j;
        break;
      }
    }
    if (i >= 0) for (let k = i; k < i + t.length; k++) on[k] = true;
  }
  const parts: [string, boolean][] = [];
  for (let i = 0; i < label.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last[1] === on[i]) last[0] += label[i];
    else parts.push([label[i], on[i]]);
  }
  return parts;
}

/** The element on the open section that shows a row: the smallest one whose text starts with `find` (else contains
 *  it), lifted to its row or block so the whole row lights up. Null when the page does not show it (yet). */
export function findRow(pane: HTMLElement, find: string): HTMLElement | null {
  const want = fold(find).trim();
  if (!want) return null;
  const all = pane.querySelectorAll<HTMLElement>(".set-label, .mrow-name, .mgroup-head, h2, label, .mrow, button, span, div");
  let starts: HTMLElement | null = null;
  let contains: HTMLElement | null = null;
  for (const el of all) {
    const text = fold(el.textContent ?? "").trim();
    if (!text || text.length > want.length + 60) continue;
    if (text.startsWith(want)) {
      if (!starts || starts.contains(el)) starts = el;
    } else if (text.includes(want) && (!contains || contains.contains(el))) contains = el;
  }
  const el = starts ?? contains;
  return el ? (el.closest<HTMLElement>(".mrow, .mgroup-head, .mpage-head, .mac-pending") ?? el) : null;
}
