'use strict';
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

async function verify() {
  const profile = await mkdtemp(path.join(tmpdir(), 'tele2drive-update-ui-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: [path.join(__dirname, 'update-ui-fixture.js'), '--user-data-dir=' + profile],
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    const banner = page.locator('#avisoAtualizacao');
    const action = banner.locator('#btBaixarAtualizacao');
    await banner.getByRole('button', { name: 'Check for updates' }).waitFor();
    await page.evaluate(() => {
      window.api.__pausarResposta('verificarAtualizacao');
      window.api.__limparChamadas();
    });
    await action.click();
    await page.waitForFunction(() => window.api.__chamadas().some((call) => call.canal === 'verificarAtualizacao' && call.args[0] === true));
    await page.evaluate(() => window.api.__emitirProgresso({ atual: '0.11.2-ci.9.1', versao: '0.11.2-ci.9.2', percent: 42 }));
    await banner.getByRole('button', { name: 'Downloading 42%' }).waitFor();
    assert.ok(await action.isDisabled());
    await page.evaluate(() => {
      window.api.__setResposta('verificarAtualizacao', { ok: true, data: { disponivel: true, atual: '0.11.2-ci.9.1', versao: '0.11.2-ci.9.2', pronto: true } });
      window.api.__liberarResposta('verificarAtualizacao');
    });
    await banner.getByRole('button', { name: 'Install Update' }).waitFor();
    const installs = () => page.evaluate(() => window.api.__chamadas().filter(({ canal }) => canal === 'instalarAtualizacao').length);
    assert.equal(await installs(), 0);
    await action.click();
    await page.waitForFunction(() => window.api.__chamadas().some(({ canal }) => canal === 'instalarAtualizacao'));
    assert.equal(await installs(), 1);
    await page.reload();
    await banner.getByRole('button', { name: 'Check for updates' }).waitFor();
    await page.evaluate(() => {
      window.api.__setResposta('verificarAtualizacao', { ok: false, error: 'Download SHA-256 does not match' });
    });
    await action.click();
    await page.getByText('Download SHA-256 does not match').waitFor();
    assert.equal(await installs(), 0);
    await banner.waitFor({ state: 'hidden' });
    console.log('Playwright: update progress, explicit installation and verification failure passed');
  } finally {
    await app?.close();
    await rm(profile, { force: true, recursive: true });
  }
}

verify().catch((error) => { console.error(error); process.exitCode = 1; });
