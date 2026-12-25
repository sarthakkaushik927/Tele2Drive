'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const { readReleaseNotes } = require('./release-notes');

const dist = path.join(__dirname, '..', 'dist-public');
const archives = fs.readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((file) => file.isFile() && file.name === 'app.asar')
  .map((file) => path.join(file.parentPath || file.path, file.name));
assert.ok(archives.length, 'No packaged app.asar found');

for (const archive of archives) {
  const files = asar.listPackage(archive);
  assert.ok(!files.some((file) => /chave-api\.dat$/.test(file)), `App key included in ${archive}`);
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  assert.equal(pkg.variant, 'public');
  assert.equal(pkg.name, 'tele2drive', 'The existing app profile name must survive branding changes');
  if (process.env.GITHUB_ACTIONS === 'true') {
    assert.equal(pkg.ciBuild, `${pkg.version}-ci.${process.env.GITHUB_RUN_NUMBER}.${process.env.GITHUB_RUN_ATTEMPT}`);
    assert.deepEqual(asar.extractFile(archive, 'RELEASE_NOTES.md'), readReleaseNotes());
  }
  assert.ok(files.some((file) => /renderer[/\\]bundle\.js$/.test(file)), 'Renderer bundle missing');
  // Every TypeScript module in src has to be there compiled; a missing one breaks the app at start.
  const modules = fs.readdirSync(path.join(__dirname, '..', 'src')).filter((file) => file.endsWith('.ts')).map((file) => path.basename(file, '.ts'));
  assert.ok(modules.length > 0);
  for (const module of modules) {
    assert.ok(files.some((file) => file.replace(/\\/g, '/').endsWith(`/src/${module}.js`)), `Compiled ${module} module missing`);
  }
  console.log(`Verified public package: ${archive}`);
}
