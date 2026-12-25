import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { executar } from './helpers.js';
import { appAntigoMac, baixarPacote, guardarInstalacaoWindows, limparAtualizacoes, pacoteDaPlataforma, substituirAppImage, mostrarNotas, URL_PREFIXO } from '../src/atualizacao.js';

executar('update installation', async () => {
  const root = await mkdtemp(path.join(process.cwd(), '.test-update-'));
  try {
    const bytes = Buffer.from('new AppImage');
    const name = 'Tele2Drive-Public-Linux.AppImage';
    const url = URL_PREFIXO.replace('/tag/', '/download/') + 'v0.11.2-ci.9.2/' + name;
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const release = { tag: 'v0.11.2-ci.9.2', assets: [{ name, browser_download_url: url, digest, size: bytes.length }] };
    const asset = pacoteDaPlataforma(release, 'linux', 'x64');
    assert.throws(() => pacoteDaPlataforma(release, 'linux', 'arm64'), /unsupported/i);
    assert.throws(() => pacoteDaPlataforma({ ...release, assets: [] }, 'linux', 'x64'), /verification/i);
    const file = path.join(root, name);
    for (const contents of [Buffer.from('short'), Buffer.alloc(bytes.length + 1), Buffer.alloc(bytes.length)]) {
      await assert.rejects(baixarPacote(asset, file, () => {}, async () => Readable.from([contents])), /size|SHA-256/i);
      await assert.rejects(stat(file), { code: 'ENOENT' });
      await assert.rejects(stat(file + '.part'), { code: 'ENOENT' });
    }
    const progress: number[] = [];
    await baixarPacote(asset, file, (percent) => progress.push(percent), async () => Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]));
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(progress, [25, 100]);

    const installed = path.join(root, 'Installed.AppImage');
    await writeFile(installed, 'previous');
    await chmod(installed, 0o755);
    const backup = installed + '.previous';
    await assert.rejects(substituirAppImage(file, installed, backup, asset, async () => { throw new Error('permission denied'); }), /permission denied/);
    assert.equal(await readFile(installed, 'utf8'), 'previous');
    await assert.rejects(stat(backup), { code: 'ENOENT' });
    await substituirAppImage(file, installed, backup, asset);
    assert.deepEqual(await readFile(installed), bytes);
    assert.equal(await readFile(backup, 'utf8'), 'previous');

    const windows = path.join(root, 'windows');
    const recovery = path.join(root, 'previous-windows');
    await mkdir(windows);
    const exe = 'Tele2Drive Public.exe';
    await writeFile(path.join(windows, exe), 'previous executable');
    await assert.rejects(guardarInstalacaoWindows(windows, recovery, async (_source, dest) => {
      await mkdir(dest);
      await writeFile(path.join(String(dest), exe), 'partial executable');
      throw new Error('out of disk space');
    }), /disk space/);
    await assert.rejects(stat(recovery), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(windows, exe), 'utf8'), 'previous executable');
    await guardarInstalacaoWindows(windows, recovery);
    await rm(path.join(windows, exe));
    assert.equal(await readFile(path.join(recovery, exe), 'utf8'), 'previous executable');

    // --- cleanup of old packages and recovery copies ---
    const updates = path.join(root, 'updates');
    const fill = async () => {
      await rm(updates, { recursive: true, force: true });
      for (const build of ['0.11.2', '0.11.3-ci.9.1', '0.11.3-ci.10.1', '0.11.3-ci.11.1', '0.11.3-ci.12.1', '0.11.3-ci.13.1']) {
        await mkdir(path.join(updates, build, 'previous', 'resources'), { recursive: true });
        await writeFile(path.join(updates, build, 'previous', 'resources', 'app.asar'), 'recovery');
      }
      await mkdir(path.join(updates, 'notes'));
      await writeFile(path.join(updates, '0.11.1'), 'a file, not a folder');
    };
    assert.deepEqual(await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.10.1' }), { removidos: [], falhas: [] });
    // Manual install of ci.10: older and equal builds go; of the newer ones only the newest stays.
    await fill();
    await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.10.1' });
    assert.deepEqual((await readdir(updates)).sort(), ['0.11.1', '0.11.3-ci.13.1', 'notes']);
    // A pending update that did not take effect keeps its recovery copy, without the partial files.
    await fill();
    const pending = path.join(updates, '0.11.3-ci.11.1');
    await mkdir(path.join(pending, '.previous-abc123', 'app'), { recursive: true });
    await writeFile(path.join(pending, 'setup.exe.part'), 'partial');
    await writeFile(path.join(pending, 'setup.exe'), 'package');
    await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.10.1', pendente: '0.11.3-ci.11.1' });
    assert.deepEqual((await readdir(updates)).sort(), ['0.11.1', '0.11.3-ci.11.1', '0.11.3-ci.13.1', 'notes']);
    assert.deepEqual((await readdir(pending)).sort(), ['previous', 'setup.exe']);
    // The running build is the target or newer: everything goes.
    await fill();
    await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.13.1' });
    assert.deepEqual((await readdir(updates)).sort(), ['0.11.1', 'notes']);
    // An unknown running build deletes nothing, and one locked folder does not stop the others.
    await fill();
    assert.deepEqual((await limparAtualizacoes({ root: updates, atual: 'dev' })).removidos, []);
    const partial = await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.13.1', remover: async (target) => {
      if (target.endsWith('ci.9.1')) throw new Error('locked');
      await rm(target, { recursive: true });
    } });
    assert.equal(partial.removidos.length, 5);
    assert.match(partial.falhas.join(), /ci\.9\.1: locked/);
    // Links are never followed or removed.
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'keep'), 'keep');
    await symlink(outside, path.join(updates, '0.10.0'), 'junction');
    await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.13.1' });
    assert.equal(await readFile(path.join(outside, 'keep'), 'utf8'), 'keep');

    const images = path.join(root, 'images');
    await mkdir(images);
    const image = path.join(images, 'T.AppImage');
    for (const suffix of ['', '.previous-0.11.3-ci.9.1', '.previous-0.11.3-ci.10.1', '.previous-0.11.3-ci.11.1', '.previous-mine']) {
      await writeFile(image + suffix, 'image');
    }
    await writeFile(path.join(images, 'Other.AppImage.previous-0.11.3-ci.9.1'), 'image');
    await limparAtualizacoes({ root: updates, atual: '0.11.3-ci.10.1', appImages: [image, image] });
    assert.deepEqual((await readdir(images)).sort(), ['Other.AppImage.previous-0.11.3-ci.9.1', 'T.AppImage', 'T.AppImage.previous-0.11.3-ci.11.1', 'T.AppImage.previous-mine']);

    // --- the old macOS bundle name ---
    const apps = path.join(root, 'Applications');
    const oldApp = path.join(apps, 'Tele2Drive Public.app');
    const newExe = path.join(apps, 'TeleDrive Public.app', 'Contents', 'MacOS', 'TeleDrive Public');
    await mkdir(path.dirname(newExe), { recursive: true });
    assert.equal(await appAntigoMac(newExe), undefined);
    await mkdir(path.join(oldApp, 'Contents'), { recursive: true });
    assert.equal(await appAntigoMac(newExe), undefined, 'no Info.plist: not verifiably ours');
    const plist = (id: string) => writeFile(path.join(oldApp, 'Contents', 'Info.plist'), `<dict><key>CFBundleIdentifier</key>\n<string>${id}</string></dict>`);
    await plist('com.dimzfrantic.tele2drive');
    assert.equal(await appAntigoMac(newExe), undefined, 'the personal build is a different app');
    await plist('com.dimzfrantic.tele2drive.public');
    assert.equal(await appAntigoMac(newExe), oldApp);
    assert.equal(await appAntigoMac(path.join(oldApp, 'Contents', 'MacOS', 'Tele2Drive Public')), undefined, 'never the running app');

    const data = path.join(root, 'data');
    await mkdir(data);
    const notes = path.join(root, 'notes.md');
    await writeFile(notes, 'Offline release notes');
    const seen = path.join(data, 'last-build');
    const shown: string[] = [];
    const show = async (text: string) => { shown.push(text); };
    await mostrarNotas('0.11.2-ci.9.1', seen, notes, false, show);
    await mostrarNotas('0.11.2-ci.9.2', seen, notes, true, show);
    await mostrarNotas('0.11.2-ci.9.2', seen, notes, true, show);
    await mostrarNotas('0.11.2-ci.10.1', seen, notes, true, show);
    await mostrarNotas('0.11.2-ci.9.2', seen, notes, true, show);
    assert.deepEqual(shown, ['Offline release notes', 'Offline release notes']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
