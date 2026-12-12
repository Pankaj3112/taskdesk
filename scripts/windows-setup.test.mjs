import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cscArgs, fileVersion, findCsc, infoSource, SOURCE } from './windows-setup.mjs';

test('fileVersion: four numbers, a prerelease suffix dropped', () => {
  assert.equal(fileVersion('0.4.130'), '0.4.130.0');
  assert.equal(fileVersion('2.5.7-beta.4'), '2.5.7.0'); // private-scan: allow a version number, no address
  assert.throws(() => fileVersion('nope'));
});

test('infoSource: the version the starter compares, and the exe version info', () => {
  const s = infoSource('0.4.130');
  assert.match(s, /SetupInfo \{ public const string Version = "0\.4\.130"; \}/);
  assert.match(s, /AssemblyFileVersion\("0\.4\.130\.0"\)/);
  assert.match(s, /AssemblyProduct\("Taskdesk"\)/);
});

test('cscArgs: a windowed exe with our icon and Squirrel setup embedded under the name the starter reads', () => {
  const a = cscArgs({ out: 'o.exe', sources: ['a.cs', 'b.cs'], icon: 'i.ico', squirrelSetup: 's.exe' });
  assert.ok(a.includes('/target:winexe'));
  assert.ok(a.includes('/win32icon:i.ico'));
  assert.ok(a.includes('/resource:s.exe,SquirrelSetup.exe'));
  assert.deepEqual(a.slice(-2), ['a.cs', 'b.cs']);
  assert.match(fs.readFileSync(SOURCE, 'utf8'), /GetManifestResourceStream\("SquirrelSetup\.exe"\)/);
});

test('findCsc: CSC first, then the 64-bit Framework, then the 32-bit one', () => {
  assert.equal(findCsc({ CSC: 'X:\\csc.exe' }, () => true), 'X:\\csc.exe');
  assert.throws(() => findCsc({ CSC: 'X:\\csc.exe' }, () => false));
  const only32 = (p) => p.includes('Framework\\');
  assert.equal(findCsc({ WINDIR: 'C:\\Windows' }, only32), 'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe');
  assert.equal(findCsc({ WINDIR: 'C:\\Windows' }, () => true), 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe');
  assert.throws(() => findCsc({ WINDIR: 'C:\\Windows' }, () => false));
});

test('the starter: one setup at a time, --update-now for an installed app, silent installs unchanged', () => {
  const cs = fs.readFileSync(SOURCE, 'utf8');
  assert.match(cs, /@"Local\\Taskdesk\.Setup"/);
  assert.match(cs, /--process-start-args \\"--update-now\\"/);
  assert.match(cs, /if \(installed >= ours\) return 0;/);
});
