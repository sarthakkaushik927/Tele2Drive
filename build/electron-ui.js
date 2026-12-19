'use strict';
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

async function withAppPage(test, args = []) {
  const profile = await mkdtemp(path.join(tmpdir(), 'teledrive-ui-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: [path.join(__dirname, 'electron-ui-fixture.js'), '--user-data-dir=' + profile, ...args],
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    await page.waitForFunction(() => document.getElementById('versaoApp'));
    await test(page);
  } finally {
    await app?.close();
    await rm(profile, { force: true, recursive: true, maxRetries: 5 });
  }
}

module.exports = { withAppPage };
