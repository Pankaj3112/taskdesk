// TaskdeskSetup.exe, the Windows download: the starter in scripts/windows-setup/TaskdeskSetup.cs around Squirrel's
// Setup.exe (embedded as the resource SquirrelSetup.exe). Squirrel's setup alone, run again while Taskdesk is
// installed, ends the app and installs everything anew, and two at once fail with "Installation has failed"; the
// starter says "already being installed", or starts the installed app with --update-now (electron/main.cjs). Built by
// scripts/build-desktop.mjs --installer with the .NET Framework's csc.exe (on every Windows 10/11); pure parts tested
// in windows-setup.test.mjs, the real behaviour by scripts/windows-install-check.ps1 -Starter in CI.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SOURCE = path.join(here, 'windows-setup', 'TaskdeskSetup.cs');

/** "0.4.130" or "0.4.130-beta.1" → "0.4.130.0" (Windows' file version: four numbers). */
export function fileVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  if (!m) throw new Error(`Not a version: ${version}`);
  return `${m[1]}.${m[2]}.${m[3]}.0`;
}

/** The generated C# file: the version the starter compares with the installed one, and the exe's version info. */
export function infoSource(version) {
  const fv = fileVersion(version);
  const plain = fv.replace(/\.0$/, '');
  return [
    'using System.Reflection;',
    '[assembly: AssemblyTitle("Taskdesk Setup")]',
    '[assembly: AssemblyProduct("Taskdesk")]',
    '[assembly: AssemblyCompany("Taskdesk")]',
    '[assembly: AssemblyDescription("Installs Taskdesk")]',
    `[assembly: AssemblyVersion("${fv}")]`,
    `[assembly: AssemblyFileVersion("${fv}")]`,
    `[assembly: AssemblyInformationalVersion("${plain}")]`,
    `static class SetupInfo { public const string Version = "${plain}"; }`,
    '',
  ].join('\r\n');
}

/** csc.exe's arguments: a windowed exe (no console), our icon, Squirrel's setup as the resource SquirrelSetup.exe. */
export function cscArgs({ out, sources, icon, squirrelSetup }) {
  return ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', `/out:${out}`, `/win32icon:${icon}`, `/resource:${squirrelSetup},SquirrelSetup.exe`, ...sources];
}

/** The .NET Framework 4 compiler of this Windows (64-bit first), or CSC. */
export function findCsc(env = process.env, exists = fs.existsSync) {
  if (env.CSC) {
    if (!exists(env.CSC)) throw new Error(`CSC ${env.CSC} is not there.`);
    return env.CSC;
  }
  const win = env.WINDIR || env.windir || 'C:\\Windows';
  for (const fw of ['Framework64', 'Framework']) {
    const csc = path.win32.join(win, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe');
    if (exists(csc)) return csc;
  }
  throw new Error(`No csc.exe of the .NET Framework 4 under ${win}\\Microsoft.NET.`);
}

/** Builds `out` (TaskdeskSetup.exe) around `squirrelSetup`. */
export function buildSetup({ out, squirrelSetup, version, icon }) {
  const csc = findCsc();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taskdesk-setup-'));
  try {
    const info = path.join(tmp, 'SetupInfo.cs');
    fs.writeFileSync(info, infoSource(version));
    const r = spawnSync(csc, cscArgs({ out, sources: [SOURCE, info], icon, squirrelSetup }), { encoding: 'utf8' });
    if (r.status !== 0) {
      process.stderr.write(r.stdout || '');
      process.stderr.write(r.stderr || '');
      throw new Error(`csc failed (exit ${r.status ?? r.signal}).`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
