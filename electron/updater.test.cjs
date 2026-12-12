const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { wantsUpdateNow, squirrelEvent, pickRelease, newer, downloadedBytes, updateExe, windowsIdentity, SQUIRREL_ID } = require('./updater.cjs');

test('squirrelEvent reads the installer’s start arguments', () => {
  assert.equal(squirrelEvent(['Taskdesk.exe', '--squirrel-install', '0.1.5']), 'install');
  assert.equal(squirrelEvent(['Taskdesk.exe', '--squirrel-updated', '0.1.6']), 'updated');
  assert.equal(squirrelEvent(['Taskdesk.exe', '--squirrel-uninstall']), 'uninstall');
  assert.equal(squirrelEvent(['Taskdesk.exe', '--squirrel-obsolete']), 'obsolete');
  assert.equal(squirrelEvent(['Taskdesk.exe', '--squirrel-firstrun']), null);
  assert.equal(squirrelEvent(['Taskdesk.exe', '--server=https://example.com']), null);
  assert.equal(squirrelEvent(undefined), null);
});

test('newer compares X.Y.Z', () => {
  assert.equal(newer('0.1.10', '0.1.9'), true);
  assert.equal(newer('0.2.0', '0.1.99'), true);
  assert.equal(newer('0.1.9', '0.1.9'), false);
  assert.equal(newer('0.1.8', '0.1.9'), false);
  assert.equal(newer('bad', '0.1.0'), false);
});

const rel = (tag, extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets: [{ name: 'RELEASES' }, { name: 'taskdesk-x-full.nupkg' }], ...extra });

test('pickRelease takes the newest desktop release with a RELEASES file', () => {
  const list = [
    rel('v0.3.0'), // a release of the service, not the app
    rel('desktop'), // the rolling download link
    rel('desktop-v0.1.12'),
    rel('desktop-v0.1.14', { assets: [{ name: 'TaskdeskSetup.exe' }] }), // still uploading
    rel('desktop-v0.1.15', { draft: true }),
    rel('desktop-v0.1.16', { prerelease: true }),
    rel('desktop-v0.1.13', { assets: [{ name: 'RELEASES' }, { name: 'taskdesk-0.1.13-full.nupkg', size: 104857600 }] }),
  ];
  assert.deepEqual(pickRelease(list, '0.1.10', 'o/r'), { version: '0.1.13', shown: '0.1.13', feed: 'https://github.com/o/r/releases/download/desktop-v0.1.13', size: 104857600 });
  assert.equal(pickRelease([rel('desktop-v0.1.12')], '0.1.10', 'o/r').size, 0); // no package listed: size unknown
  assert.equal(pickRelease(list, '0.1.13', 'o/r'), null);
  assert.equal(pickRelease(null, '0.1.0'), null);
});

test('updateExe sits one folder above app-<version>', () => {
  const p = updateExe('/x/taskdesk/app-0.1.5/Taskdesk.exe');
  assert.ok(p.replace(/\\/g, '/').endsWith('/x/taskdesk/Update.exe'), p);
});

test('the installed app claims the id Squirrel writes into its shortcuts', () => {
  // Squirrel.Windows: com.squirrel.<nuspec id>.<exe without .exe>, from the installer options of build-desktop.mjs.
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.mjs'), 'utf8');
  const id = /createWindowsInstaller\(\{[\s\S]*?\n\s+name: '([^']+)'/.exec(build)?.[1];
  const exe = /const exeName = platform === 'win32' \? '([^']+)'/.exec(build)?.[1];
  assert.ok(id && exe, 'installer name and exe found in build-desktop.mjs');
  assert.equal(SQUIRREL_ID, `com.squirrel.${id.replace(/ /g, '')}.${exe.replace(/\.exe$/, '').replace(/ /g, '')}`);
});

test('windowsIdentity: installed by Squirrel, the shortcuts’ id and the install’s stable files', () => {
  const exe = path.join('/x', 'taskdesk', 'app-0.2.7', 'Taskdesk.exe');
  const id = windowsIdentity(exe, (p) => p === path.resolve('/x', 'taskdesk', 'Update.exe'));
  assert.equal(id.installed, true);
  assert.equal(id.appId, 'com.squirrel.taskdesk.Taskdesk');
  assert.deepEqual(id.details, {
    appId: 'com.squirrel.taskdesk.Taskdesk',
    appIconPath: path.resolve('/x', 'taskdesk', 'Taskdesk.exe'), // the stub, not app-0.2.7\ (an update deletes it)
    appIconIndex: 0,
    relaunchCommand: `"${path.resolve('/x', 'taskdesk', 'Update.exe')}" --processStart "Taskdesk.exe"`,
    relaunchDisplayName: 'Taskdesk',
  });
});

test('windowsIdentity: the zip (no Update.exe) never claims the Squirrel id', () => {
  const exe = path.join('/x', 'Downloads', 'Taskdesk-win32-x64', 'Taskdesk.exe');
  const id = windowsIdentity(exe, () => false);
  assert.equal(id.installed, false);
  assert.notEqual(id.appId, SQUIRREL_ID);
  assert.match(id.appId, /^Taskdesk\.Desktop\.Portable\.[0-9a-f]{10}$/);
  assert.deepEqual(id.details, { appId: id.appId, appIconPath: exe, appIconIndex: 0, relaunchCommand: `"${exe}"`, relaunchDisplayName: 'Taskdesk' });
  // The same folder keeps its id; another copy gets its own.
  assert.equal(windowsIdentity(exe, () => false).appId, id.appId);
  assert.notEqual(windowsIdentity(path.join('/y', 'Taskdesk-win32-x64', 'Taskdesk.exe'), () => false).appId, id.appId);
  // An app-<version> folder without Update.exe next to it is not an install.
  assert.equal(windowsIdentity(path.join('/x', 'app-0.2.7', 'Taskdesk.exe'), () => false).installed, false);
  // Update.exe one folder up but not in app-<version>\ (the zip unpacked into another folder): not an install either.
  assert.equal(windowsIdentity(path.join('/x', 'taskdesk', 'zip', 'Taskdesk.exe'), () => true).installed, false);
});

test('downloadedBytes: the biggest package of that version in the packages folder', () => {
  const entries = [
    { name: 'RELEASES', size: 90 },
    { name: 'taskdesk-0.1.12-full.nupkg', size: 99_000_000 }, // the version installed now
    { name: 'taskdesk-0.1.13-full.nupkg', size: 41_000_000 },
    { name: 'taskdesk-0.1.13-delta.nupkg', size: 2_000_000 },
  ];
  assert.equal(downloadedBytes(entries, '0.1.13'), 41_000_000);
  assert.equal(downloadedBytes(entries, '0.1.14'), 0);
  assert.equal(downloadedBytes(null, '0.1.13'), 0);
});

// ---- Linux ----
const { linuxAsset, pickLinuxRelease, parseSums, swapAppImage, setupLinux } = require('./updater.cjs');
const crypto = require('node:crypto');
const os = require('node:os');

test('linuxAsset names the file each install updates from', () => {
  assert.equal(linuxAsset('appimage', 'x64'), 'Taskdesk-x86_64.AppImage');
  assert.equal(linuxAsset('appimage', 'arm64'), 'Taskdesk-aarch64.AppImage');
  assert.equal(linuxAsset('deb', 'x64'), 'taskdesk_amd64.deb');
  assert.equal(linuxAsset('rpm', 'arm64'), 'taskdesk-aarch64.rpm');
  assert.equal(linuxAsset('portable'), null);
  // The packaging script writes the same names (scripts/desktop-linux.mjs).
  const pkg = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'desktop-linux.mjs'), 'utf8');
  assert.match(pkg, /`Taskdesk-\$\{names\.appimage\}\.AppImage`/);
  assert.match(pkg, /`taskdesk_\$\{names\.deb\}\.deb`/);
  assert.match(pkg, /`taskdesk-\$\{names\.rpm\}\.rpm`/);
});

const lrel = (tag, names = ['Taskdesk-x86_64.AppImage', 'SHA256SUMS'], extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, html_url: `https://example.com/${tag}`, assets: names.map((name) => ({ name, browser_download_url: `https://example.com/${tag}/${name}`, digest: name === 'SHA256SUMS' ? null : `sha256:${'a'.repeat(64)}` })), ...extra });

test('pickLinuxRelease: newest release with the file and SHA256SUMS', () => {
  const list = [
    lrel('desktop'),
    lrel('desktop-v0.2.9', ['Taskdesk-x86_64.AppImage']), // no sums: skipped
    lrel('desktop-v0.2.8'),
    lrel('desktop-v0.2.10', ['TaskdeskSetup.exe', 'RELEASES', 'SHA256SUMS']), // Windows only
    lrel('desktop-v0.2.11', undefined, { draft: true }),
    lrel('desktop-v0.2.7'),
  ];
  const p = pickLinuxRelease(list, '0.2.5', 'Taskdesk-x86_64.AppImage', 'o/r');
  assert.deepEqual(p, { version: '0.2.8', shown: '0.2.8', tag: 'desktop-v0.2.8', url: 'https://example.com/desktop-v0.2.8/Taskdesk-x86_64.AppImage', sums: 'https://example.com/desktop-v0.2.8/SHA256SUMS', digest: 'a'.repeat(64), page: 'https://example.com/desktop-v0.2.8' });
  assert.equal(pickLinuxRelease(list, '0.2.8', 'Taskdesk-x86_64.AppImage'), null);
  assert.equal(pickLinuxRelease(list, '0.2.0', 'taskdesk_amd64.deb'), null);
});

test('parseSums reads sha256sum output', () => {
  const t = `${'b'.repeat(64)}  Taskdesk-x86_64.AppImage\n${'C'.repeat(64)} *taskdesk_amd64.deb\n`;
  assert.equal(parseSums(t, 'Taskdesk-x86_64.AppImage'), 'b'.repeat(64));
  assert.equal(parseSums(t, 'taskdesk_amd64.deb'), 'c'.repeat(64));
  assert.equal(parseSums(t, 'Taskdesk-aarch64.AppImage'), null);
});

const bodyOf = (buf) => new Response(buf);

test('swapAppImage: checked by SHA-256, swapped in one rename, the old file kept on a mismatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-upd-'));
  const app = path.join(dir, 'Taskdesk-x86_64.AppImage');
  fs.writeFileSync(app, 'old');
  const fresh = Buffer.from('new version');
  const want = crypto.createHash('sha256').update(fresh).digest('hex');
  const fetch = async () => bodyOf(fresh);
  await assert.rejects(swapAppImage({ fetch, url: 'u', want: 'f'.repeat(64), appImage: app }), /SHA-256 does not match/);
  assert.equal(fs.readFileSync(app, 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(dir), ['Taskdesk-x86_64.AppImage']); // no partial file left
  await assert.rejects(swapAppImage({ fetch, url: 'u', want, digest: 'e'.repeat(64), appImage: app }), /disagree/);
  await assert.rejects(swapAppImage({ fetch, url: 'u', want: null, appImage: app }), /no SHA-256/);
  const seen = [];
  const sized = async () => new Response(fresh, { headers: { 'content-length': String(fresh.length) } });
  await swapAppImage({ fetch: sized, url: 'u', want, digest: want, appImage: app, onProgress: (p) => seen.push(p) });
  assert.equal(fs.readFileSync(app, 'utf8'), 'new version');
  assert.deepEqual(seen, [{ received: fresh.length, total: fresh.length }]); // Update Now's progress bar
  if (process.platform !== 'win32') assert.equal(fs.statSync(app).mode & 0o777, 0o755); // Windows has no exec bits
});

test('setupLinux: the AppImage downloads and is ready; a .deb only hears of it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-upd-'));
  const app = path.join(dir, 'Taskdesk-x86_64.AppImage');
  fs.writeFileSync(app, 'old');
  const fresh = Buffer.from('v2');
  const sum = crypto.createHash('sha256').update(fresh).digest('hex');
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const debArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const list = [lrel('desktop-v0.3.1', [`Taskdesk-${arch}.AppImage`, `taskdesk_${debArch}.deb`, 'SHA256SUMS'], {})];
  list[0].assets.forEach((a) => (a.digest = null));
  const net = {
    fetch: async (u) => {
      if (u === 'api') return new Response(JSON.stringify(list), { headers: { etag: 'e1' } });
      if (u.endsWith('SHA256SUMS')) return new Response(`${sum}  Taskdesk-${arch}.AppImage\n`);
      return bodyOf(fresh);
    },
  };
  const relaunched = [];
  const fakeApp = { getVersion: () => '0.3.0', relaunch: (o) => relaunched.push(o), exit: () => relaunched.push('exit') };
  const u = setupLinux({ app: fakeApp, net, shell: {}, kind: 'appimage', appImage: app, api: 'api', every: 0, channel: () => 'edge' });
  assert.equal(u.state(), 'idle');
  assert.equal(await u.now(), 'restarting');
  assert.equal(fs.readFileSync(app, 'utf8'), 'v2');
  assert.equal(relaunched[0].execPath, app);
  assert.equal(relaunched[1], 'exit');
  // The app's own restart (main.cjs: linux.cjs restartApp) wins over Electron's relaunch.
  fs.writeFileSync(app, 'old');
  const restarted = [];
  const own = setupLinux({ app: fakeApp, net, shell: {}, kind: 'appimage', appImage: app, api: 'api', every: 0, channel: () => 'edge', restart: () => restarted.push('restart') });
  assert.equal(await own.now(), 'restarting');
  assert.deepEqual(restarted, ['restart']);
  assert.equal(relaunched.length, 2, 'no relaunch + exit of its own');

  const opened = [];
  const told = [];
  const d = setupLinux({ app: fakeApp, net, shell: { openExternal: async (p) => opened.push(p) }, kind: 'deb', api: 'api', every: 0, channel: () => 'edge', notify: (v, p) => told.push([v, p]) });
  assert.equal(await d.check(), true);
  assert.equal(d.state(), 'available');
  await d.check();
  assert.deepEqual(told, [['0.3.1', 'https://example.com/desktop-v0.3.1']]); // told once per version
  assert.equal(await d.now(), 'notice');
  assert.deepEqual(opened, ['https://example.com/desktop-v0.3.1']);

  assert.equal(setupLinux({ app: fakeApp, net, shell: {}, kind: 'portable', every: 0 }).state(), 'off');
  assert.equal(setupLinux({ app: fakeApp, net, shell: {}, kind: 'appimage', appImage: path.join(dir, 'gone'), every: 0 }).state(), 'off');
});

test('pickMacRelease: the newest release with this architecture\'s Mac zip and feed', () => {
  const { pickMacRelease, macAssets } = require('./updater.cjs');
  const rel = (tag, names, extra = {}) => ({ tag_name: tag, assets: names.map((name) => ({ name, size: 7 })), ...extra });
  const both = (a) => [`Taskdesk-darwin-${a}.zip`, `RELEASES-darwin-${a}.json`];
  const releases = [
    rel('desktop-v0.4.0', ['RELEASES', 'Taskdesk-darwin-arm64.zip']), // no feed yet: still uploading
    rel('desktop-v0.3.2', [...both('arm64'), ...both('x64'), 'RELEASES.json', 'Taskdesk-darwin-universal.zip']),
    rel('desktop-v0.3.5', both('arm64'), { draft: true }),
    rel('desktop-v0.3.1', both('arm64')),
    rel('desktop-v0.3.3', both('x64')), // an Intel-only release is nothing for an Apple silicon app
    rel('v9.9.9', both('arm64')),
  ];
  assert.deepEqual(macAssets('arm64'), { zip: 'Taskdesk-darwin-arm64.zip', feed: 'RELEASES-darwin-arm64.json' });
  assert.deepEqual(macAssets('x64'), { zip: 'Taskdesk-darwin-x64.zip', feed: 'RELEASES-darwin-x64.json' });
  assert.deepEqual(pickMacRelease(releases, '0.3.0', 'acme/td', 'arm64'), { version: '0.3.2', shown: '0.3.2', feed: 'https://github.com/acme/td/releases/download/desktop-v0.3.2/RELEASES-darwin-arm64.json', size: 7 });
  assert.deepEqual(pickMacRelease(releases, '0.3.0', 'acme/td', 'x64'), { version: '0.3.3', shown: '0.3.3', feed: 'https://github.com/acme/td/releases/download/desktop-v0.3.3/RELEASES-darwin-x64.json', size: 7 });
  assert.equal(pickMacRelease(releases, '0.3.3', undefined, 'x64'), null);
  assert.equal(pickMacRelease(releases, '0.3.2', undefined, 'arm64'), null);
  assert.equal(pickMacRelease(null, '0.0.1'), null);
});

test('the universal bridge: the names apps of the earlier universal releases look for stay in the signing script until 2026-12-20', () => {
  const { MAC_ZIP, MAC_FEED } = require('./updater.cjs');
  assert.equal(MAC_ZIP, 'Taskdesk-darwin-universal.zip');
  assert.equal(MAC_FEED, 'RELEASES.json');
});

const { channelOf, updateChannel, setUpdateChannel, pointerTag, releaseSource } = require('./updater.cjs');

test('channelOf reads the service channel words, trunk is edge', () => {
  assert.equal(channelOf('stable\n'), 'stable');
  assert.equal(channelOf(' Beta '), 'beta');
  assert.equal(channelOf('edge'), 'edge');
  assert.equal(channelOf('trunk'), 'edge');
  assert.equal(channelOf('nightly'), null);
  assert.equal(channelOf(undefined), null);
});

test('updateChannel: env first, then the file, else stable, and it never writes the file', () => {
  const files = new Map();
  const fsx = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: () => assert.fail('updateChannel writes nothing (#1203)'),
    mkdirSync: () => {},
  };
  assert.equal(updateChannel({ env: { TASKDESK_UPDATE_CHANNEL: 'beta' }, file: '/c', fsx }), 'beta');
  assert.equal(updateChannel({ env: {}, file: '/c', fsx }), 'stable');
  assert.equal(files.has('/c'), false);
  files.set('/c', 'edge\n');
  assert.equal(updateChannel({ env: {}, file: '/c', fsx }), 'edge');
  files.set('/c', 'garbage\n');
  assert.equal(updateChannel({ env: {}, file: '/c', fsx }), 'stable');
});

test('setUpdateChannel writes the channel file, only a real channel, and says what the app follows', () => {
  const files = new Map();
  const fsx = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: (f, t) => files.set(f, t),
    mkdirSync: () => {},
  };
  assert.equal(setUpdateChannel('beta', { env: {}, file: '/c', fsx }), 'beta');
  assert.equal(files.get('/c'), 'beta\n');
  assert.equal(setUpdateChannel('trunk', { env: {}, file: '/c', fsx }), 'edge');
  assert.equal(setUpdateChannel('nightly', { env: {}, file: '/c', fsx }), null);
  assert.equal(files.get('/c'), 'edge\n', 'a wrong word changes nothing');
  // TASKDESK_UPDATE_CHANNEL still wins: the answer says what the app really follows
  assert.equal(setUpdateChannel('stable', { env: { TASKDESK_UPDATE_CHANNEL: 'edge' }, file: '/c', fsx }), 'edge');
  // a file that can not be written
  assert.equal(setUpdateChannel('beta', { env: {}, file: '/c', fsx: { ...fsx, writeFileSync: () => { throw new Error('EACCES'); } } }), null);
});

test('pointerTag reads the build a pointer release names', () => {
  assert.equal(pointerTag({ body: 'Stable: v0.3.1.\n<!-- desktop: desktop-v0.3.60 -->' }), 'desktop-v0.3.60');
  assert.equal(pointerTag({ body: 'desktop-v0.3.60' }), null);
  assert.equal(pointerTag(null), null);
});

/** A fake GitHub: url → JSON (404 when missing), counting requests and answering 304 to a known ETag. */
function fakeGitHub(routes) {
  const calls = [];
  const fetch = async (url, o) => {
    calls.push(url);
    if (!(url in routes)) return { ok: false, status: 404, headers: { get: () => null } };
    const etag = `"${url}"`;
    if (o?.headers?.['if-none-match'] === etag) return { ok: false, status: 304, headers: { get: () => etag } };
    return { ok: true, status: 200, headers: { get: () => etag }, json: async () => routes[url] };
  };
  return { fetch, calls };
}

test('releaseSource: edge takes the list, stable and beta the build their pointer names', async () => {
  const api = 'https://api.github.com/repos/o/r';
  const build = (v) => ({ tag_name: `desktop-v${v}`, assets: [{ name: 'RELEASES' }] });
  const routes = {
    [`${api}/releases?per_page=30`]: [build('0.3.62'), build('0.3.61'), build('0.3.60')],
    [`${api}/releases/tags/desktop-stable`]: { body: '<!-- desktop: desktop-v0.3.60 -->' },
    [`${api}/releases/tags/desktop-beta`]: { body: '<!-- desktop: desktop-v0.3.61 -->' },
    [`${api}/releases/tags/desktop-v0.3.60`]: build('0.3.60'),
    [`${api}/releases/tags/desktop-v0.3.61`]: build('0.3.61'),
  };
  const gh = fakeGitHub(routes);
  const src = releaseSource({ fetch: gh.fetch, repo: 'o/r' });
  assert.deepEqual((await src('edge')).map((r) => r.tag_name), ['desktop-v0.3.62', 'desktop-v0.3.61', 'desktop-v0.3.60']);
  assert.deepEqual((await src('stable')).map((r) => r.tag_name), ['desktop-v0.3.60']);
  assert.deepEqual((await src('beta')).map((r) => r.tag_name), ['desktop-v0.3.61']);
  assert.equal(pickRelease(await src('stable'), '0.3.62', 'o/r'), null, 'no channel goes back to an older build');
  assert.equal(pickRelease(await src('stable'), '0.3.59', 'o/r').version, '0.3.60');
  // beta also gets a release that is newer than its beta
  routes[`${api}/releases/tags/desktop-stable`] = { body: '<!-- desktop: desktop-v0.3.62 -->' };
  routes[`${api}/releases/tags/desktop-v0.3.62`] = build('0.3.62');
  const fresh = releaseSource({ fetch: fakeGitHub(routes).fetch, repo: 'o/r' });
  assert.deepEqual((await fresh('beta')).map((r) => r.tag_name), ['desktop-v0.3.62']);
  // no pointer yet: nothing to update to
  const none = releaseSource({ fetch: fakeGitHub({}).fetch, repo: 'o/r' });
  assert.deepEqual(await none('stable'), []);
});

test('releaseSource sends the ETag again and reuses the answer of a 304', async () => {
  const url = 'https://api.github.com/repos/o/r/releases?per_page=30';
  const gh = fakeGitHub({ [url]: [{ tag_name: 'desktop-v0.3.62' }] });
  const src = releaseSource({ fetch: gh.fetch, repo: 'o/r' });
  assert.equal((await src('edge')).length, 1);
  assert.equal((await src('edge')).length, 1, 'the 304 gives the cached list');
  assert.equal(gh.calls.length, 2);
});

test('startChannel: a fresh install starts on the channel of its own build', () => {
  const { startChannel } = require('./updater.cjs');
  assert.equal(startChannel('0.3.60', '0.3.60', '0.3.64'), 'stable', 'the Stable download');
  assert.equal(startChannel('0.3.59', '0.3.60', '0.3.64'), 'stable', 'an older build');
  assert.equal(startChannel('0.3.64', '0.3.60', '0.3.64'), 'beta', 'the Beta download');
  assert.equal(startChannel('0.3.66', '0.3.60', '0.3.64'), 'edge', 'a build from the releases list');
  assert.equal(startChannel('0.3.66', null, null), 'stable', 'no stable yet');
  assert.equal(startChannel('0.3.66', '0.3.60', null), 'edge');
});

test('firstChannel: env and an existing file win; a missing file gets the build channel, offline nothing', async () => {
  const { firstChannel } = require('./updater.cjs');
  const files = new Map();
  const fsx = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: (f, t) => files.set(f, t),
    mkdirSync: () => {},
  };
  const pointer = async (n) => (n === 'stable' ? 'desktop-v0.3.60' : 'desktop-v0.3.64');
  assert.equal(await firstChannel({ env: { TASKDESK_UPDATE_CHANNEL: 'edge' }, file: '/c', fsx, pointer, current: '0.3.64' }), 'edge');
  assert.equal(files.has('/c'), false);
  const offline = async () => { throw new Error('offline'); };
  assert.equal(await firstChannel({ env: {}, file: '/c', fsx, pointer: offline, current: '0.3.64' }), 'stable');
  assert.equal(files.has('/c'), false, 'offline: asks again next time');
  assert.equal(await firstChannel({ env: {}, file: '/c', fsx, pointer, current: '0.3.64' }), 'beta');
  assert.equal(files.get('/c'), 'beta\n');
  assert.equal(await firstChannel({ env: {}, file: '/c', fsx, pointer, current: '0.3.70' }), 'beta', 'the file stays');
  files.set('/c', 'garbage\n');
  assert.equal(await firstChannel({ env: {}, file: '/c', fsx, pointer, current: '0.3.64' }), 'stable');
  assert.equal(files.get('/c'), 'garbage\n');
});

test('ownChannel: a new beta install hands on beta before its first update check, writes nothing (#1104)', async () => {
  const { ownChannel } = require('./updater.cjs');
  const files = new Map();
  const fsx = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: () => assert.fail('nothing written'),
    mkdirSync: () => {},
  };
  let asked = 0;
  const pointer = async (n) => (asked++, n === 'stable' ? 'desktop-v0.3.60' : 'desktop-v0.3.64');
  const own = ownChannel({ env: {}, file: '/c', fsx, pointer, current: '0.3.64' });
  assert.equal(own.now(), 'stable', 'not asked yet');
  assert.equal(await own.get(), 'beta', 'the Beta download, no channel file');
  assert.equal(own.now(), 'beta');
  assert.equal(await own.get(), 'beta');
  assert.equal(asked, 2, 'the pointers once');
  files.set('/c', 'edge\n');
  assert.equal(own.now(), 'edge', 'the file (Settings › Care, the update check) wins');
  assert.equal(ownChannel({ env: { TASKDESK_UPDATE_CHANNEL: 'stable' }, file: '/c', fsx, pointer, current: '0.3.64' }).now(), 'stable');
  // Offline: stable for now, asked again next time.
  let up = false;
  const flaky = async (n) => { if (!up) throw new Error('offline'); return pointer(n); };
  const later = ownChannel({ env: {}, file: '/none', fsx, pointer: flaky, current: '0.3.64' });
  assert.equal(await later.get(), 'stable');
  up = true;
  assert.equal(await later.get(), 'beta');
  // A pointer that never answers: get() gives up after `wait`.
  const hung = ownChannel({ env: {}, file: '/none', fsx, pointer: () => new Promise(() => {}), current: '0.3.64', wait: 20 });
  assert.equal(await hung.get(), 'stable');
});

test('releaseSource.pointer names the build of a pointer release', async () => {
  const api = 'https://api.github.com/repos/o/r';
  const src = releaseSource({ fetch: fakeGitHub({ [`${api}/releases/tags/desktop-beta`]: { body: '<!-- desktop: desktop-v0.3.64 -->' } }).fetch, repo: 'o/r' });
  assert.equal(await src.pointer('beta'), 'desktop-v0.3.64');
  assert.equal(await src.pointer('stable'), null);
});

test('a release shows the name a person reads: the Taskdesk version and the build, not the updaters\' number', () => {
  const { shownOf, pickRelease } = require('./updater.cjs');
  assert.equal(shownOf({ name: 'Taskdesk desktop 0.3.3 (build 195)' }, '0.3.195'), '0.3.3 (build 195)');
  assert.equal(shownOf({ name: 'Taskdesk desktop 0.3.94' }, '0.3.94'), '0.3.94'); // a release from before #1008
  assert.equal(shownOf({ name: 'something else' }, '0.3.95'), '0.3.95');
  assert.equal(shownOf(null, '0.3.95'), '0.3.95');
  // The order stays the technical version's: desktop-v0.3.195 (shown 0.3.3) is newer than an install at 0.3.94.
  const list = [rel('desktop-v0.3.195', { name: 'Taskdesk desktop 0.3.3 (build 195)' }), rel('desktop-v0.3.94', { name: 'Taskdesk desktop 0.3.94' })];
  const p = pickRelease(list, '0.3.94', 'o/r');
  assert.equal(p.version, '0.3.195');
  assert.equal(p.shown, '0.3.3 (build 195)');
});

test('reading the channel at start writes nothing, so a new Beta install still starts on beta (#1099)', async () => {
  const { ownChannel, firstChannel } = require('./updater.cjs');
  const mem = () => {
    const files = new Map();
    return {
      files,
      readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
      writeFileSync: (f, t) => void files.set(f, t),
      mkdirSync: () => {},
    };
  };
  const pointer = async (n) => (n === 'stable' ? 'desktop-v0.3.60' : 'desktop-v0.3.64');
  const fresh = { env: {}, file: '/c', pointer, current: '0.3.64' };
  // What the app does now: the start-up read (ownChannel) and then the first update check.
  const fsx = mem();
  assert.equal(await ownChannel({ ...fresh, fsx }).get(), 'beta');
  assert.equal(fsx.files.has('/c'), false, 'the read writes no file');
  assert.equal(await firstChannel({ ...fresh, fsx }), 'beta');
  assert.equal(fsx.files.get('/c'), 'beta\n');
  // Why it must not write: a stable file before the first check keeps the Beta install on stable for good.
  const before = mem();
  before.writeFileSync('/c', 'stable\n'); // what the start-up read did before (updateChannel with write)
  assert.equal(await firstChannel({ ...fresh, fsx: before }), 'stable');
});

test("main.cjs answers ipc 'update:channel' with ownChannel, which writes nothing", () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'main.cjs'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("ipcMain.handle('update:channel'"));
  assert.ok(line, "no ipc 'update:channel' handler");
  assert.match(line, /ownChannel\.get\(\)/);
  assert.doesNotMatch(line, /write: true/);
});

test('ownChannel.get() reflects an external edit to the channel file without restarting (#1347)', async () => {
  const { ownChannel } = require('./updater.cjs');
  const files = new Map([['/c', 'beta\n']]);
  const fsx = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: () => assert.fail('nothing written'),
    mkdirSync: () => {},
  };
  const own = ownChannel({ env: {}, file: '/c', fsx, pointer: async () => assert.fail('no network needed'), current: '0.4.124' });
  assert.equal(await own.get(), 'beta');
  files.set('/c', '\uFEFFedge\r\n');
  assert.equal(await own.get(), 'edge');
});

test('hotfix desktop builds: edge skips release/X.Y builds, beta and stable take them via pointer', async () => {
  const { isHotfixRelease, pickRelease } = require('./updater.cjs');
  const api = 'https://api.github.com/repos/o/r';
  const masterRel = rel('desktop-v0.4.200', { body: 'Built from master.' });
  const hotfixRel = rel('desktop-v0.4.215', { body: 'Branch: release/0.4\n<!-- release-branch: release/0.4 -->' });
  assert.equal(isHotfixRelease(masterRel), false);
  assert.equal(isHotfixRelease(hotfixRel), true);

  const src = releaseSource({
    fetch: fakeGitHub({
      [`${api}/releases?per_page=30`]: [hotfixRel, masterRel],
      [`${api}/releases/tags/desktop-beta`]: { body: '<!-- desktop: desktop-v0.4.215 -->' },
      [`${api}/releases/tags/desktop-stable`]: { body: '<!-- desktop: desktop-v0.4.215 -->' },
      [`${api}/releases/tags/desktop-v0.4.215`]: hotfixRel,
    }).fetch,
    repo: 'o/r',
  });

  // Edge never sees the release/0.4 hotfix build even when its build number is higher.
  const edgeList = await src('edge');
  assert.deepEqual(edgeList.map((r) => r.tag_name), ['desktop-v0.4.200']);
  assert.equal(pickRelease(edgeList, '0.4.200', 'o/r'), null);

  // Beta and stable resolve the hotfix build through their channel pointers.
  assert.deepEqual((await src('beta')).map((r) => r.tag_name), ['desktop-v0.4.215']);
  assert.deepEqual((await src('stable')).map((r) => r.tag_name), ['desktop-v0.4.215']);
  assert.equal(pickRelease(await src('stable'), '0.4.200', 'o/r').version, '0.4.215');
});

test('wantsUpdateNow: TaskdeskSetup.exe over an installed app passes --update-now', () => {
  assert.equal(wantsUpdateNow(['Taskdesk.exe', '--update-now']), true);
  assert.equal(wantsUpdateNow(['Taskdesk.exe', '--squirrel-install', '1.0.0']), false);
  assert.equal(wantsUpdateNow(undefined), false);
});
