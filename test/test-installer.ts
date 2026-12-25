// Builds real NSIS installers around a tiny dummy app and installs them, to prove that
// build/installer.nsh leaves no old copy behind and touches nothing else. Windows only, a few
// minutes: run it with `tsx test/test-installer.ts` after changing the installer. It uses its own
// app ID and product name and removes everything it creates.
//
// The all-users scope needs administrator rights, so its cleanup code runs here against a stand-in
// registry key (T2D_MACHINE_*); elevation itself is not covered.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'electron-builder';
import { assert, executar } from './helpers.js';

const NAME = 'TeleDrive Cleanup Test', OLD = 'Tele2Drive Cleanup Test';
const APP_ID = 'test.teledrive.cleanup', MACHINE_KEY = 'Software\\TeleDriveCleanupTestMachine';
const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const local = process.env.LOCALAPPDATA!, roaming = process.env.APPDATA!;
const cache = path.join(local, 'teledrive-cleanup-test-updater');
const programs = path.join(local, 'Programs');
const startMenu = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs');

function ps(script: string): string {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || `PowerShell exited with ${r.status}`);
  return r.stdout.trim();
}
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const shortcut = (link: string, target: string) => ps(`$l=(New-Object -ComObject WScript.Shell).CreateShortcut(${q(link)}); $l.TargetPath=${q(target)}; $l.Save()`);
const target = (link: string) => ps(`(New-Object -ComObject WScript.Shell).CreateShortcut(${q(link)}).TargetPath`);
const reg = (...args: string[]) => spawnSync(path.join(system, 'reg.exe'), args, { encoding: 'utf8' });

async function main() {
  const desktop = ps("[Environment]::GetFolderPath('Desktop')");
  const root = await mkdtemp(path.join(tmpdir(), 'teledrive-installer-'));
  const children: ReturnType<typeof spawn>[] = [];
  const at = (...p: string[]) => path.join(root, ...p);
  const links = [desktop, startMenu].flatMap((dir) => [NAME, OLD].map((name) => path.join(dir, name + '.lnk')));
  const ours = [cache, path.join(programs, NAME), path.join(programs, OLD)];
  for (const file of [...links, ...ours]) assert.ok(!existsSync(file), `left by something else, remove it first: ${file}`);

  // Something that looks like the packaged app. ping.exe stands in for long-running programs.
  async function payload(dir: string, name: string) {
    await mkdir(path.join(dir, 'resources', 'vendor'), { recursive: true });
    await mkdir(path.join(dir, 'locales'), { recursive: true });
    await copyFile(path.join(system, 'PING.EXE'), path.join(dir, name + '.exe'));
    await copyFile(path.join(system, 'PING.EXE'), path.join(dir, 'resources', 'vendor', 'rclone.exe'));
    await writeFile(path.join(dir, 'resources', 'app.asar'), name);
    await writeFile(path.join(dir, 'locales', 'en-US.pak'), 'x');
    await writeFile(path.join(dir, 'ffmpeg.dll'), 'x');
  }
  async function installer(id: string, name: string, include?: string) {
    const project = at('project-' + id);
    await payload(at('app-' + id), name);
    await mkdir(project);
    await writeFile(path.join(project, 'package.json'), JSON.stringify({ name: 'teledrive-cleanup-test', version: '1.0.0', description: 'test', author: 'test' }));
    await build({
      projectDir: project, prepackaged: at('app-' + id), win: ['nsis'], x64: true, publish: 'never',
      config: {
        appId: APP_ID, productName: name, electronVersion: '45.8.2', npmRebuild: false, compression: 'store',
        directories: { output: at('out-' + id) },
        win: { icon: path.resolve('assets/icon.ico') },
        nsis: {
          oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true,
          createStartMenuShortcut: true, shortcutName: name, artifactName: 'cleanup-test.exe', ...(include ? { include } : {}),
        },
      },
    });
    return at('out-' + id, 'cleanup-test.exe');
  }
  // NSIS wants /D= last and unquoted, even with spaces.
  function install(setup: string, dir: string) {
    const r = spawnSync(`"${setup}" /S /currentuser /D=${dir}`, { shell: true, timeout: 180_000 });
    assert.equal(r.status, 0, `setup failed for ${dir}`);
    assert.ok(existsSync(path.join(dir, 'resources', 'app.asar')), `not installed in ${dir}`);
  }
  const run = (...file: string[]) => {
    const child = spawn(path.join(...file), ['-n', '600', '127.0.0.1'], { stdio: 'ignore' });
    children.push(child);
    return child;
  };
  const stopped = async (child: ReturnType<typeof spawn>) => {
    for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    return child.exitCode !== null || child.signalCode !== null;
  };
  // Clicks the default button (Next, Install, OK, Finish) of the wizard until it closes; returns
  // the captions and message texts it showed. Windows appear on screen for a few seconds.
  function wizard(setup: string, dir: string) {
    return ps(`
      Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class W {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static List<string> Click(uint pid) {
    var seen = new List<string>(); var wins = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var c = new StringBuilder(99); GetClassName(h, c, 99);
      if (p == pid && IsWindowVisible(h) && c.ToString() == "#32770") wins.Add(h); return true; }, IntPtr.Zero);
    foreach (var h in wins) { var t = new StringBuilder(999); GetWindowText(GetDlgItem(h, 0xFFFF), t, 999); if (t.Length > 0) seen.Add(t.ToString().Replace("\\n", " ").Replace("\\r", "")); }
    // a message box disables the wizard behind it
    foreach (var h in wins) { var b = GetDlgItem(h, 1); if (b == IntPtr.Zero) b = GetDlgItem(h, 2);
      if (IsWindowEnabled(h) && IsWindowEnabled(b)) PostMessage(b, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
    return seen;
  }
}
'@
      $p = Start-Process -FilePath ${q(setup)} -ArgumentList ${q('/currentuser /D=' + dir)} -PassThru
      for ($i = 0; $i -lt 90 -and -not $p.HasExited; $i++) { [W]::Click($p.Id); Start-Sleep -Milliseconds 700 }
      if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force; throw 'the wizard did not finish' }`);
  }
  const gone = (dir: string) => assert.ok(!existsSync(dir), `still there: ${dir}`);
  const ok = (name: string) => console.log('OK: ' + name);

  try {
    const hooks = path.resolve('build/installer.nsh');
    const standIn = at('stand-in.nsh');
    await writeFile(standIn, [
      '!define T2D_MACHINE_ROOT HKCU', `!define T2D_MACHINE_KEY "${MACHINE_KEY}"`, `!define T2D_MACHINE_UNINSTALL_KEY "${MACHINE_KEY}\\Uninstall"`,
      '!define T2D_MACHINE_VERB "open"', '!define T2D_MACHINE_ARGS "/S /currentuser --updated"', '!define T2D_MACHINE_SILENT IDYES', `!include "${hooks}"`, '',
    ].join('\r\n'));
    // The old release had the old name and none of these hooks.
    const oldSetup = await installer('old', OLD);
    const newSetup = await installer('new', NAME, standIn);
    // Also proves that the shipped defaults compile (warnings are errors).
    await installer('shipped', NAME, hooks);
    ok('installers build');

    const profile = at('profile');
    await mkdir(profile);
    await writeFile(path.join(profile, 'sentinel'), 'user data');

    // 1. Old name, another folder, app and rclone running from the old folder.
    install(oldSetup, at('one', OLD));
    assert.ok(existsSync(cache), 'the old installer cached itself');
    assert.ok(existsSync(path.join(desktop, OLD + '.lnk')));
    const app = run(at('one', OLD), OLD + '.exe');
    const rclone = run(at('one', OLD), 'resources', 'vendor', 'rclone.exe');
    install(newSetup, at('two', NAME));
    assert.ok(await stopped(app) && await stopped(rclone));
    gone(at('one', OLD)); gone(cache);
    for (const link of links) {
      if (link.endsWith(OLD + '.lnk')) gone(link);
      else assert.equal(target(link).toLowerCase(), at('two', NAME, NAME + '.exe').toLowerCase());
    }
    ok('renamed app in another folder, running, with shortcuts and cached installer');

    // 2. Same folder, app running.
    const running = run(at('two', NAME), NAME + '.exe');
    install(newSetup, at('two', NAME));
    assert.ok(await stopped(running));
    ok('reinstall over a running copy');

    // 3. The old copy's uninstaller is missing; the user kept a file of their own in the folder.
    await rm(at('two', NAME, `Uninstall ${NAME}.exe`));
    await writeFile(at('two', NAME, 'my notes.txt'), 'mine');
    const orphan = run(at('two', NAME), 'resources', 'vendor', 'rclone.exe');
    install(newSetup, at('three', NAME));
    assert.ok(await stopped(orphan));
    gone(at('two', NAME, NAME + '.exe')); gone(at('two', NAME, 'resources'));
    assert.ok(existsSync(at('two', NAME, 'my notes.txt')));
    ok('missing uninstaller: program files go, a user file stays');

    // 4. Unregistered old copies beside the new one and in the default folder, a dead shortcut, a
    //    shortcut that still works, and folders that only look similar.
    await payload(at('four', OLD), OLD);
    await payload(path.join(programs, OLD), OLD);
    await payload(at('four', 'TeleDrive'), 'TeleDrive');
    await mkdir(at('four', 'Tele2Drive Cleanup Test data'));
    shortcut(path.join(desktop, OLD + '.lnk'), at('nowhere', OLD + '.exe'));
    shortcut(path.join(startMenu, OLD + '.lnk'), at('four', 'TeleDrive', 'TeleDrive.exe'));
    install(newSetup, at('four', NAME));
    gone(at('four', OLD)); gone(path.join(programs, OLD)); gone(at('three', NAME)); gone(path.join(desktop, OLD + '.lnk'));
    assert.ok(existsSync(at('four', 'TeleDrive', 'TeleDrive.exe')), 'the personal build stays');
    assert.ok(existsSync(at('four', 'Tele2Drive Cleanup Test data')));
    assert.ok(existsSync(path.join(startMenu, OLD + '.lnk')), 'a working shortcut stays');
    await rm(path.join(startMenu, OLD + '.lnk'));
    ok('unregistered copies and dead shortcuts go, similar folders stay');

    // 5. A folder with the old name but without the program is not ours.
    await mkdir(at('five', OLD, 'resources'), { recursive: true });
    await writeFile(at('five', OLD, 'resources', 'thesis.txt'), 'mine');
    install(newSetup, at('five', NAME));
    assert.ok(existsSync(at('five', OLD, 'resources', 'thesis.txt')));
    ok('a folder without the program is left alone');

    // 6. A copy registered in the other scope is removed by its own uninstaller.
    install(oldSetup, at('machine', OLD));
    assert.equal(reg('add', `HKCU\\${MACHINE_KEY}`, '/v', 'InstallLocation', '/d', at('machine', OLD), '/f').status, 0);
    const machineApp = run(at('machine', OLD), OLD + '.exe');
    install(newSetup, at('six', NAME));
    assert.ok(await stopped(machineApp));
    gone(at('machine', OLD));
    ok('a copy registered in the other scope');

    // 7. Installing into a subfolder of the old copy must not delete the new one.
    install(newSetup, at('six', NAME, 'nested', NAME));
    assert.ok(existsSync(at('six', NAME, 'nested', NAME, NAME + '.exe')));
    ok('the new copy survives inside the old folder');

    // 8. The wizard asks before closing an app that still runs from the previous folder.
    const open = run(at('six', NAME, 'nested', NAME), 'resources', 'vendor', 'rclone.exe');
    const messages = wizard(newSetup, at('eight', NAME));
    assert.match(messages, /is running/i);
    assert.ok(await stopped(open));
    assert.ok(existsSync(at('eight', NAME, NAME + '.exe')));
    gone(at('six', NAME, 'nested', NAME));
    ok('the wizard closes a leftover process after asking');

    assert.ok(existsSync(path.join(profile, 'sentinel')));
  } finally {
    for (const child of children) child.kill();
    const guid = reg('query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'Cleanup Test', '/d').stdout
      .match(/Uninstall\\([0-9a-f-]{36})/i)?.[1];
    if (guid) {
      reg('delete', `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`, '/f');
      reg('delete', `HKCU\\Software\\${guid}`, '/f');
    }
    reg('delete', `HKCU\\${MACHINE_KEY}`, '/f');
    for (const file of [...links, ...ours, root]) await rm(file, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

if (process.platform === 'win32') executar('installer cleanup', main);
else console.log('SKIP: the NSIS installer is Windows only');
