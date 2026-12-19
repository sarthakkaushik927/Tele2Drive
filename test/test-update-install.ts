import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { executar } from './helpers.js';
import { baixarPacote, guardarInstalacaoWindows, pacoteDaPlataforma, substituirAppImage, mostrarNotas, URL_PREFIXO } from '../src/atualizacao.js';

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
