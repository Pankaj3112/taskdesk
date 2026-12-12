// The desktop app's updates outside the Mac. Windows: install and updates through Squirrel.Windows (the installer
// scripts/build-desktop.mjs --installer makes). Linux: the AppImage updates itself (setupLinux, below), a .deb or .rpm
// install only hears of a new version (its package manager installs it).
//
// Windows (Squirrel.Windows):
// Setup.exe installs Taskdesk per person into %LOCALAPPDATA%\taskdesk (no admin): Update.exe there and the app in
// app-<version>\. New versions come from GitHub Releases: every release `desktop-v<version>` of the repository carries
// RELEASES and the full .nupkg (.github/workflows/desktop-release.yml makes one when the app changed). The app asks
// GitHub's API for the newest such release, points Electron's autoUpdater (Squirrel) at that release's download folder
// and lets it download in the background; the new version starts at the next start of the app, or at once with
// Update Now (File › Update Now, ⇧U, ⌘K). Pure parts are tested in updater.test.cjs.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const REPO = 'taskdeskdev/taskdesk';
const TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const EVERY = 5 * 60 * 1000; // a check every 5 min, like the Mac app's update job (scripts/install.sh StartInterval 300)

// Update channels, the same three as the service's (docs/RELEASING.md, "Update channels"): every build
// desktop-v<version> is on edge; promote.yml points the pointer releases desktop-beta and desktop-stable at the build
// that belongs to a beta or a release. The app follows the person's channel, the file the service and Settings › Care
// use (~/.taskdesk/update-channel, TASKDESK_UPDATE_CHANNEL first): edge every build, beta the beta or the release
// (whichever is newer), stable the release. An app without a channel file is on stable and writes that file, so
// Settings › Care can switch it. No channel goes back: only a newer build than the running one is taken.
const CHANNELS = ['stable', 'beta', 'edge'];

/** A channel word as the service reads it: stable, beta or edge (`trunk` is edge's old name), else null. */
function channelOf(text) {
  const c = String(text || '').trim().toLowerCase();
  if (c === 'trunk') return 'edge';
  return CHANNELS.includes(c) ? c : null;
}

/** The channel file of this person: <TASKDESK_DATA or ~/.taskdesk>/update-channel (server/serverupdate.ts). */
function channelFile(env = process.env, home = require('node:os').homedir()) {
  return env.TASKDESK_UPDATE_CHANNEL_FILE || path.join(env.TASKDESK_DATA || path.join(home, '.taskdesk'), 'update-channel');
}

/**
 * The channel the app updates on: TASKDESK_UPDATE_CHANNEL, else the channel file, else stable. It never writes: a
 * stable file written before the first update check (firstChannel) would keep a new Beta install on stable (#1203).
 */
function updateChannel({ env = process.env, file = channelFile(env), fsx = fs } = {}) {
  const fromEnv = channelOf(env.TASKDESK_UPDATE_CHANNEL);
  if (fromEnv) return fromEnv;
  let text = null;
  try {
    text = fsx.readFileSync(file, 'utf8');
  } catch {}
  return channelOf(text) || 'stable';
}

/**
 * Writes the channel the app follows from now on (the channel file, like the service's POST /api/update-channel).
 * Returns the channel, or null for a word that is no channel or a file that can not be written. A channel set by
 * TASKDESK_UPDATE_CHANNEL still wins when the app reads it, so the answer is what `updateChannel` says afterwards.
 */
function setUpdateChannel(channel, { env = process.env, file = channelFile(env), fsx = fs } = {}) {
  const c = channelOf(channel);
  if (!c) return null;
  try {
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    fsx.writeFileSync(file, `${c}\n`);
  } catch {
    return null;
  }
  return updateChannel({ env, file, fsx });
}

/**
 * The channel a fresh install starts on: the channel of the build it was installed from (`current`), given the builds
 * the pointer releases name (versions, or null). The website's Stable download is stable's build, its Beta download
 * beta's (desktop-channel.yml), so the person starts where they chose: not newer than stable → stable; newer, but not
 * newer than beta → beta; newer than both (a build taken from the releases list) → edge.
 */
function startChannel(current, stable, beta) {
  if (!stable || !newer(current, stable)) return 'stable';
  if (beta && !newer(current, beta)) return 'beta';
  return 'edge';
}

/**
 * The channel to update on, like updateChannel, but an install without a channel file (its first check) starts on the
 * channel of its own build (startChannel) and writes it, so Settings › Care shows it. `pointer(name)` gives the build
 * a pointer release names (releaseSource's .pointer). When GitHub does not answer: stable, nothing written (the next
 * check asks again).
 */
async function firstChannel({ env = process.env, file = channelFile(env), fsx = fs, pointer, current }) {
  const fromEnv = channelOf(env.TASKDESK_UPDATE_CHANNEL);
  if (fromEnv) return fromEnv;
  let text = null;
  try {
    text = fsx.readFileSync(file, 'utf8');
  } catch {}
  if (text !== null) return channelOf(text) || 'stable';
  let c;
  try {
    const [stable, beta] = await Promise.all([pointer('stable'), pointer('beta')]);
    c = startChannel(current, versionOfTag(stable), versionOfTag(beta));
  } catch {
    return 'stable';
  }
  try {
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    fsx.writeFileSync(file, `${c}\n`);
  } catch {}
  return c;
}

/**
 * The channel this app hands on to a server it sets up (#1104): the env or the channel file when they name one, else
 * the build's own channel (startChannel, as firstChannel), so a new install knows it before its first update check
 * writes the file. Nothing is written here. `get()` asks the pointers when needed (at most `wait` ms, then what is
 * known); `now()` is the same without waiting (stable until the pointers answered).
 */
function ownChannel({ env = process.env, file = channelFile(env), fsx = fs, pointer, current, wait = 5000 }) {
  let guess = null;
  let asking = null;
  const known = () => {
    const fromEnv = channelOf(env.TASKDESK_UPDATE_CHANNEL);
    if (fromEnv) return fromEnv;
    let text = null;
    try {
      text = fsx.readFileSync(file, 'utf8');
    } catch {}
    return text !== null ? channelOf(text) || 'stable' : null;
  };
  const ask = () =>
    (asking ??= (async () => {
      const [stable, beta] = await Promise.all([pointer('stable'), pointer('beta')]);
      guess = startChannel(current, versionOfTag(stable), versionOfTag(beta));
    })()
      .catch(() => {})
      .finally(() => (asking = null)));
  const now = () => known() || guess || 'stable';
  async function get() {
    if (known() || guess) return now();
    let timer;
    await Promise.race([ask(), new Promise((r) => (timer = setTimeout(r, wait)))]);
    clearTimeout(timer);
    return now();
  }
  return { now, get };
}

/** The build a pointer release (desktop-beta, desktop-stable) names: the tag in its body, else null. */
function pointerTag(release) {
  const m = /<!--\s*desktop:\s*(desktop-v\d+\.\d+\.\d+)\s*-->/.exec(String(release?.body || ''));
  return m ? m[1] : null;
}

/** Whether a desktop release was built from a hotfix release/X.Y branch (not for the edge channel). */
function isHotfixRelease(release) {
  return /<!--\s*release-branch:\s*release\/\d+\.\d+\s*-->/.test(String(release?.body || ''));
}

const versionOfTag = (tag) => (TAG.exec(String(tag || '')) || []).slice(1).join('.');

/**
 * Where the releases come from for a channel: `fetch` (net.fetch), `list` the URL of the releases list (edge; a test
 * points it at its own). Returns async (channel) => [release, …] for the pick functions below. Each URL keeps its
 * ETag: GitHub answers 304 to an unchanged one, which does not count against its rate limit.
 */
function releaseSource({ fetch, repo = REPO, list = `https://api.github.com/repos/${repo}/releases?per_page=30` }) {
  const cache = new Map();
  const get = async (url) => {
    const c = cache.get(url);
    const res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Taskdesk', ...(c?.etag ? { 'if-none-match': c.etag } : {}) } });
    if (res.status === 304 && c) return c.data;
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const data = await res.json();
    cache.set(url, { etag: res.headers.get('etag'), data });
    return data;
  };
  const source = async (channel) => {
    if (channel === 'edge') return ((await get(list)) || []).filter((r) => !isHotfixRelease(r));
    const tags = [];
    for (const name of channel === 'beta' ? ['beta', 'stable'] : ['stable']) {
      const t = pointerTag(await get(`https://api.github.com/repos/${repo}/releases/tags/desktop-${name}`));
      if (t) tags.push(t);
    }
    const best = tags.reduce((a, t) => (!a || newer(versionOfTag(t), versionOfTag(a)) ? t : a), null);
    if (!best) return [];
    const r = await get(`https://api.github.com/repos/${repo}/releases/tags/${best}`);
    return r ? [r] : [];
  };
  // The build a pointer release names (firstChannel): desktop-stable or desktop-beta.
  source.pointer = async (name) => pointerTag(await get(`https://api.github.com/repos/${repo}/releases/tags/desktop-${name}`));
  return source;
}

/** The Squirrel event this start is for (Setup.exe and Update.exe start the app with one), else null. */
function squirrelEvent(argv) {
  const a = (argv || []).find((x) => /^--squirrel-(install|updated|uninstall|obsolete)$/.test(String(x)));
  return a ? String(a).slice('--squirrel-'.length) : null;
}

/** "1.2.3" → [1, 2, 3], else null. */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || ''));
  return m ? m.slice(1).map(Number) : null;
}

function newer(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * The name a person reads for a release: its title says "Taskdesk desktop 0.3.3 (build 195)" (desktop-release.yml;
 * docs/RELEASING.md, "Version names"), so "0.3.3 (build 195)"; a release from before names only its technical
 * version, which then shows. The technical `version` stays what the updaters compare.
 */
function shownOf(release, version) {
  const m = /^Taskdesk desktop (\d+\.\d+\.\d+(?: \(build \d+\))?)$/.exec(String(release?.name || '').trim());
  return m ? m[1] : version;
}

/**
 * The newest desktop release of GitHub's release list that is newer than `current`, as {version, shown, feed, size}, else null.
 * Only published releases tagged desktop-vX.Y.Z that carry a RELEASES file count (a release still uploading does not).
 */
function pickRelease(releases, current, repo = REPO) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(String(r?.tag_name || ''));
    if (!m || r.draft || r.prerelease) continue;
    if (!(r.assets || []).some((a) => a?.name === 'RELEASES')) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    if (!newer(version, current)) continue;
    // The full package Squirrel downloads: its size is the download's 100 % (Update Now's progress bar).
    const full = (r.assets || []).find((a) => /-full\.nupkg$/i.test(String(a?.name || '')));
    if (!best || newer(version, best.version)) best = { version, shown: shownOf(r, version), feed: `https://github.com/${repo}/releases/download/${r.tag_name}`, size: Number(full?.size) || 0 };
  }
  return best;
}

// macOS (Squirrel.Mac, Electron's autoUpdater): each release desktop-v<version> carries the signed and notarized app of
// each architecture as a zip and its JSON feed (scripts/mac-sign.mjs makes them: Taskdesk-darwin-arm64.zip with
// RELEASES-darwin-arm64.json, and the same for x64). The app picks the newest release like on Windows and points
// autoUpdater at the feed of its own architecture (serverType 'json'); Squirrel.Mac downloads the zip, checks that it is
// signed by the same Developer ID and swaps the app at the next start (or at once with Update Now). The service the app
// carries (electron/localservice.cjs) updates with it. An unsigned app (a local build) cannot update: 'error'.
// The earlier releases were one universal app (Taskdesk-darwin-universal.zip, RELEASES.json) and the apps installed from
// them look for exactly these two names: the release keeps publishing them until 2026-12-20 (LEGACY_UNIVERSAL_UNTIL in
// scripts/mac-sign.mjs); the app inside already updates into its own architecture's zip.
const MAC_ZIP = 'Taskdesk-darwin-universal.zip';
const MAC_FEED = 'RELEASES.json';

/** The zip and feed names of this Mac app's architecture (`arch`: process.arch; Intel apps on Apple silicon say x64). */
function macAssets(arch = process.arch) {
  const a = arch === 'arm64' ? 'arm64' : 'x64';
  return { zip: `Taskdesk-darwin-${a}.zip`, feed: `RELEASES-darwin-${a}.json` };
}

/** The newest desktop release newer than `current` that carries this architecture's Mac zip and feed: {version, shown, feed, size}. */
function pickMacRelease(releases, current, repo = REPO, arch = process.arch) {
  let best = null;
  const names = macAssets(arch);
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(String(r?.tag_name || ''));
    if (!m || r.draft || r.prerelease) continue;
    const zip = (r.assets || []).find((a) => a?.name === names.zip);
    if (!zip || !(r.assets || []).some((a) => a?.name === names.feed)) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    if (!newer(version, current)) continue;
    if (!best || newer(version, best.version)) best = { version, shown: shownOf(r, version), feed: `https://github.com/${repo}/releases/download/${r.tag_name}/${names.feed}`, size: Number(zip.size) || 0 };
  }
  return best;
}

/**
 * How much of version `version`'s package Squirrel has downloaded so far: the biggest .nupkg of that version in the
 * install's packages\ folder (it writes the file there while it downloads). `entries`: [{name, size}].
 */
function downloadedBytes(entries, version) {
  let most = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    const name = String(e?.name || '');
    if (!/\.nupkg$/i.test(name) || !name.includes(`-${version}-`)) continue;
    most = Math.max(most, Number(e.size) || 0);
  }
  return most;
}

/** Started with --update-now (TaskdeskSetup.exe run over an installed Taskdesk): Update Now at once. */
function wantsUpdateNow(argv) {
  return (argv || []).some((a) => String(a) === '--update-now');
}

/** Update.exe of a Squirrel install: one folder above the running app-<version>\ folder. */
function updateExe(execPath = process.execPath) {
  return path.resolve(path.dirname(execPath), '..', 'Update.exe');
}

// The AppUserModelID Squirrel writes into the shortcuts it makes: com.squirrel.<nuspec id>.<exe without .exe>
// (scripts/build-desktop.mjs: name 'taskdesk', exe Taskdesk.exe). The installed app must claim exactly this id, so
// the taskbar finds its shortcut (icon, name, how to start it again) and notifications work.
const SQUIRREL_ID = 'com.squirrel.taskdesk.Taskdesk';

/**
 * Who this Windows start is on the taskbar: `appId` for the process and `details` for each window
 * (BrowserWindow.setAppDetails: the window's own AppUserModelID plus the icon, command and name the taskbar uses for
 * its button and a pin).
 *
 * Installed by Squirrel (Update.exe one folder above app-<version>\): the shortcuts' id, and the stable files of the
 * install (the Taskdesk.exe stub in the install folder carries our icon, Update.exe --processStart starts the newest
 * version), never the app-<version>\ folder an update deletes.
 *
 * Anything else (the zip unpacked somewhere, a dev run): no shortcut carries Squirrel's id there, so claiming it gave
 * the taskbar an id without a shortcut and the button showed Windows' generic icon (and a pin of an earlier copy could
 * take the id over). Such a start gets an id of its own per folder, and the window names this exe as its icon and
 * command.
 */
function windowsIdentity(execPath = process.execPath, exists = fs.existsSync) {
  const exe = path.basename(execPath);
  const update = updateExe(execPath);
  const name = 'Taskdesk';
  if (/^app-\d/i.test(path.basename(path.dirname(execPath))) && exists(update)) {
    const root = path.dirname(update);
    return {
      installed: true,
      appId: SQUIRREL_ID,
      details: { appId: SQUIRREL_ID, appIconPath: path.join(root, exe), appIconIndex: 0, relaunchCommand: `"${update}" --processStart "${exe}"`, relaunchDisplayName: name },
    };
  }
  const folder = require('node:crypto').createHash('sha256').update(path.dirname(execPath).toLowerCase()).digest('hex').slice(0, 10);
  const appId = `Taskdesk.Desktop.Portable.${folder}`;
  return {
    installed: false,
    appId,
    details: { appId, appIconPath: execPath, appIconIndex: 0, relaunchCommand: `"${execPath}"`, relaunchDisplayName: name },
  };
}

/**
 * A Squirrel event start: make or remove the shortcuts (Start menu, desktop) and quit. True when the app must not go
 * on (the caller returns at once).
 */
function handleSquirrelEvent(app, argv = process.argv) {
  const event = squirrelEvent(argv);
  if (!event) return false;
  const exe = path.basename(process.execPath);
  const run = (args) => {
    try {
      spawn(updateExe(), args, { detached: true }).on('close', () => app.quit());
    } catch {
      app.quit();
    }
  };
  if (event === 'install' || event === 'updated') run([`--createShortcut=${exe}`, '--shortcut-locations=StartMenu,Desktop']);
  else if (event === 'uninstall') {
    // Taskdesk no longer starts at sign-in, then the shortcuts go.
    try {
      app.setLoginItemSettings({ openAtLogin: false, path: updateExe(), args: ['--processStart', `"${exe}"`] });
    } catch {}
    run([`--removeShortcut=${exe}`, '--shortcut-locations=StartMenu,Desktop']);
  } else app.quit(); // obsolete: an older version after an update
  return true;
}

/**
 * The updater of the installed Windows app. `state()`: idle | checking | downloading | ready | latest | error | off.
 * `now()` checks at once and, once the new version is downloaded, restarts into it.
 */
function setup({ app, autoUpdater, net, log = () => {}, onChange = () => {}, onProgress = () => {}, repo = REPO, mac = false, channel = null, beforeInstall = () => {}, installFailed = () => {}, isInstalled = null, every = EVERY, firstAfter = 60_000 }) {
  // beforeInstall: called right before the app quits to install (Electron closes the windows before before-quit, and
  // nothing may start the app again from then on: main.cjs quitGuard, mesh.portPlan). installFailed: the updater
  // reported an error after that, so no quit follows and the app goes on (quitguard.cjs cancel).
  let installing = false;
  const install = () => {
    installing = true;
    try {
      beforeInstall();
    } catch {}
    autoUpdater.quitAndInstall();
  };
  // mac: the Mac app that carries its service (Squirrel.Mac, see pickMacRelease); else Windows (Squirrel.Windows).
  // `isInstalled`: the tests'.
  const installed = isInstalled ?? (mac ? process.platform === 'darwin' && app.isPackaged : process.platform === 'win32' && app.isPackaged && fs.existsSync(updateExe()));
  let state = installed ? 'idle' : 'off';
  let version = null; // the technical version (Squirrel's package names, the comparisons)
  let shown = null; // what a person reads: "0.3.3 (build 195)" (shownOf)
  let installWhenReady = false;
  let busy = false;
  const releases = releaseSource({ fetch: (u, o) => net.fetch(u, o), repo });
  channel = channel || (() => firstChannel({ pointer: releases.pointer, current: app.getVersion() }));
  let size = 0; // the full package's size, from the release
  let watch = null;
  // While Squirrel downloads: the bytes so far, read from the packages folder twice a second (Electron's autoUpdater
  // reports no progress of its own on Windows).
  const stopWatch = () => {
    if (watch) clearInterval(watch);
    watch = null;
  };
  const startWatch = () => {
    stopWatch();
    const dir = path.join(path.dirname(updateExe()), 'packages');
    watch = setInterval(() => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir).map((name) => ({ name, size: fs.statSync(path.join(dir, name)).size }));
      } catch {}
      onProgress({ received: downloadedBytes(entries, version), total: size });
    }, 500);
  };
  const set = (s, v) => {
    state = s;
    if (v) version = v;
    if (s === 'downloading' && !mac) startWatch(); // Squirrel.Mac writes no packages folder to watch
    else stopWatch();
    onChange(state, shown || version);
  };
  if (!installed) return { state: () => state, version: () => version, shown: () => shown || version, now: async () => 'off' };

  autoUpdater.on('error', (err) => {
    busy = false;
    log('error', err?.message || err);
    if (installing) {
      installing = false;
      try {
        installFailed(err);
      } catch {}
    }
    set('error');
  });
  autoUpdater.on('update-not-available', () => {
    busy = false;
    set('latest');
  });
  autoUpdater.on('update-available', () => set('downloading'));
  autoUpdater.on('update-downloaded', () => {
    busy = false;
    set('ready');
    log('downloaded', version);
    if (installWhenReady) install();
  });

  async function check() {
    if (busy || state === 'ready') return state === 'ready';
    busy = true;
    set('checking');
    try {
      const pick = (mac ? pickMacRelease : pickRelease)(await releases(await channel()), app.getVersion(), repo);
      if (!pick) {
        busy = false;
        set('latest');
        return false;
      }
      log('new version', pick.version, 'from', pick.feed);
      version = pick.version;
      shown = pick.shown || pick.version;
      size = pick.size || 0;
      autoUpdater.setFeedURL(mac ? { url: pick.feed, serverType: 'json' } : { url: pick.feed });
      autoUpdater.checkForUpdates(); // Squirrel downloads it; 'update-downloaded' follows
      return true;
    } catch (err) {
      busy = false;
      log('check failed', err?.message || err);
      set('error');
      return false;
    }
  }

  if (firstAfter !== null) setTimeout(check, firstAfter); // not at the first second: the window comes first
  if (every !== null) setInterval(check, every); // `null`: the tests

  return {
    state: () => state,
    version: () => version,
    shown: () => shown || version,
    // Update Now: a downloaded version starts at once; else check, and restart when the download is done.
    // Answers 'restarting', 'downloading', 'latest' or 'error'.
    now: async () => {
      if (state === 'ready') {
        install();
        return 'restarting';
      }
      installWhenReady = true;
      const found = await check();
      if (found || busy) return 'downloading';
      installWhenReady = false;
      return state === 'latest' ? 'latest' : 'error';
    },
  };
}

// ---- Linux ----------------------------------------------------------------------------------------------------------
// Electron's autoUpdater has no Linux. Each release desktop-v<version> carries, next to the Windows files, the Linux
// packages under fixed names (linuxAsset) and SHA256SUMS. The AppImage checks every 5 min like Windows: it downloads
// the new AppImage next to the running one, checks its SHA-256 (SHA256SUMS of the release, and GitHub's own digest of
// the asset when the API gives one), and swaps it in with one rename. The running app keeps its old file open (the
// rename only replaces the name), so nothing breaks; Update Now (⇧U) restarts into the new file, else the next start
// runs it. A .deb or .rpm install belongs to the package manager: the app only says a new version is out, with a link.

/** The release asset this Linux install updates from: the AppImage, or the package for a .deb/.rpm install. */
function linuxAsset(kind, arch = process.arch) {
  const a = arch === 'arm64' ? 'arm64' : 'x64';
  if (kind === 'appimage') return a === 'arm64' ? 'Taskdesk-aarch64.AppImage' : 'Taskdesk-x86_64.AppImage';
  if (kind === 'deb') return a === 'arm64' ? 'taskdesk_arm64.deb' : 'taskdesk_amd64.deb';
  if (kind === 'rpm') return a === 'arm64' ? 'taskdesk-aarch64.rpm' : 'taskdesk-x86_64.rpm';
  return null;
}

/**
 * The newest desktop release newer than `current` that carries `asset` and SHA256SUMS, as
 * {version, shown, tag, url, sums, digest, page}, else null. `digest` is GitHub's "sha256:<hex>" of the asset, when known.
 */
function pickLinuxRelease(releases, current, asset, repo = REPO) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(String(r?.tag_name || ''));
    if (!m || r.draft || r.prerelease) continue;
    const assets = r.assets || [];
    const file = assets.find((a) => a?.name === asset);
    const sums = assets.find((a) => a?.name === 'SHA256SUMS');
    if (!file || !sums) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    if (!newer(version, current)) continue;
    if (best && !newer(version, best.version)) continue;
    const dl = `https://github.com/${repo}/releases/download/${r.tag_name}`;
    const digest = /^sha256:([0-9a-f]{64})$/.exec(String(file.digest || ''))?.[1] || null;
    best = { version, shown: shownOf(r, version), tag: r.tag_name, url: file.browser_download_url || `${dl}/${asset}`, sums: sums.browser_download_url || `${dl}/SHA256SUMS`, digest, page: r.html_url || `https://github.com/${repo}/releases/tag/${r.tag_name}` };
  }
  return best;
}

/** The SHA-256 of `name` in a SHA256SUMS file (`<hex>  <name>`, also `<hex> *<name>`), else null. */
function parseSums(text, name) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

/** Where the new AppImage is downloaded: next to the running one (same folder, so the swap is one rename). */
const partFile = (appImage) => path.join(path.dirname(appImage), `.${path.basename(appImage)}.part`);

/**
 * Download `url` to the AppImage's folder, check its SHA-256 against `want` (and `digest`), then rename it over the
 * AppImage. Throws with a reason in words; on any failure the running AppImage stays as it was.
 */
async function swapAppImage({ fetch, url, want, digest, appImage, fsx = fs, onProgress = () => {} }) {
  if (!want) throw new Error('the release has no SHA-256 for this file');
  if (digest && digest !== want) throw new Error('SHA256SUMS and GitHub disagree on the file');
  const part = partFile(appImage);
  try {
    fsx.accessSync(path.dirname(appImage), fs.constants.W_OK);
  } catch {
    throw new Error(`cannot write to ${path.dirname(appImage)}`);
  }
  const res = await fetch(url, { headers: { 'user-agent': 'Taskdesk' } });
  if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`);
  const hash = crypto.createHash('sha256');
  const total = Number(res.headers?.get?.('content-length')) || 0;
  let received = 0;
  let told = 0;
  const out = fsx.createWriteStream(part, { mode: 0o755 });
  try {
    const { Readable } = require('node:stream');
    const { pipeline } = require('node:stream/promises');
    const { Transform } = require('node:stream');
    await pipeline(
      Readable.fromWeb(res.body),
      new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          received += chunk.length;
          if (Date.now() - told > 250) {
            told = Date.now();
            onProgress({ received, total });
          }
          cb(null, chunk);
        },
      }),
      out,
    );
    const got = hash.digest('hex');
    if (got !== want) throw new Error(`SHA-256 does not match (got ${got.slice(0, 12)}…, want ${want.slice(0, 12)}…)`);
    fsx.chmodSync(part, 0o755);
    fsx.renameSync(part, appImage);
  } catch (err) {
    try {
      fsx.rmSync(part, { force: true });
    } catch {}
    throw err;
  }
}

/**
 * The Linux updater. `kind`: 'appimage' (updates itself), 'deb' / 'rpm' (says a new version is out), anything else
 * off. States: idle | checking | downloading | ready | latest | available | error | off. `now()` answers
 * 'restarting', 'downloading', 'notice' (a .deb/.rpm: the download page opened), 'latest', 'error' or 'off'.
 * `api`: the releases list (GitHub's by default; the install check of CI points it at a local one).
 */
function setupLinux({ app, net, shell, kind, appImage = process.env.APPIMAGE, restart: restartApp = null, log = () => {}, onChange = () => {}, onProgress = () => {}, notify = () => {}, repo = REPO, api = `https://api.github.com/repos/${repo}/releases?per_page=30`, every = EVERY, firstAfter = 60_000, channel = null }) {
  const asset = linuxAsset(kind);
  const on = !!asset && (kind !== 'appimage' || (!!appImage && fs.existsSync(appImage)));
  let state = on ? 'idle' : 'off';
  let version = null;
  let shown = null; // what a person reads (shownOf)
  let page = null;
  let busy = null;
  const releases = releaseSource({ fetch: (u, o) => net.fetch(u, o), repo, list: api });
  channel = channel || (() => firstChannel({ pointer: releases.pointer, current: app.getVersion() }));
  let told = null;
  const set = (s) => {
    state = s;
    onChange(state, shown || version);
  };
  const fetch = (u, o) => net.fetch(u, o);
  const restart = () => {
    // main.cjs passes the app's one restart (linux.cjs restartApp: a waiter starts the AppImage's file once this
    // process is gone, #1110). Without it: the AppImage's own path (the mounted copy goes away with this process).
    if (restartApp) return void restartApp();
    app.relaunch({ execPath: appImage, args: process.argv.slice(1) });
    app.exit(0);
  };

  async function check() {
    if (!on || state === 'ready') return state === 'ready';
    if (busy) return busy;
    busy = (async () => {
      set('checking');
      try {
        const pick = pickLinuxRelease(await releases(await channel()), app.getVersion(), asset, repo);
        if (!pick) {
          set('latest');
          return false;
        }
        version = pick.version;
        shown = pick.shown || pick.version;
        page = pick.page;
        if (kind !== 'appimage') {
          set('available');
          if (told !== version) {
            told = version;
            notify(shown, page);
          }
          return true;
        }
        log('new version', version, 'from', pick.url);
        set('downloading');
        const sums = await fetch(pick.sums, { headers: { 'user-agent': 'Taskdesk' } });
        if (!sums.ok) throw new Error(`SHA256SUMS answered ${sums.status}`);
        await swapAppImage({ fetch, url: pick.url, want: parseSums(await sums.text(), asset), digest: pick.digest, appImage, onProgress });
        log('ready', version);
        set('ready');
        return true;
      } catch (err) {
        log('check failed', err?.message || err);
        set('error');
        return false;
      } finally {
        busy = null;
      }
    })();
    return busy;
  }

  if (on && every) {
    setTimeout(check, firstAfter).unref?.();
    setInterval(check, every).unref?.();
  }

  return {
    state: () => state,
    version: () => version,
    shown: () => shown || version,
    page: () => page,
    check,
    restart,
    now: async () => {
      if (!on) return 'off';
      if (state === 'ready') {
        restart();
        return 'restarting';
      }
      const found = await check();
      if (state === 'available' && page) {
        void shell.openExternal(page);
        return 'notice';
      }
      if (state === 'ready') {
        restart();
        return 'restarting';
      }
      if (found) return 'downloading';
      return state === 'latest' ? 'latest' : 'error';
    },
  };
}

module.exports = { wantsUpdateNow, shownOf, channelOf, channelFile, updateChannel, setUpdateChannel, startChannel, firstChannel, ownChannel, pointerTag, isHotfixRelease, releaseSource, squirrelEvent, pickRelease, pickMacRelease, macAssets, MAC_ZIP, MAC_FEED, newer, downloadedBytes, updateExe, windowsIdentity, handleSquirrelEvent, setup, linuxAsset, pickLinuxRelease, parseSums, swapAppImage, setupLinux, REPO, SQUIRREL_ID };
