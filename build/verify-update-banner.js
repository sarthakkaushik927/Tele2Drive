'use strict';
const assert = require('node:assert/strict');
const { withAppPage } = require('./electron-ui');

withAppPage(async (page) => {
  const panel = page.getByRole('region', { name: 'Updates' });
  const action = panel.getByRole('button', { name: 'Check for updates' });
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  await panel.getByRole('status').getByText('Build 0.11.2-ci.9.2 is available.').waitFor();

  const appearance = page.getByRole('combobox', { name: 'Appearance' });
  await appearance.selectOption('light');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await appearance.selectOption('dark');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(22, 22, 22)');
  assert.equal(await page.locator('html').evaluate((html) => html.scrollWidth <= innerWidth), true);
  await page.evaluate(() => {
    window.api.__pausarResposta('verificarAtualizacao');
    window.api.__limparChamadas();
  });
  await action.click();
  await page.waitForFunction(() => window.api.__chamadas().some((call) => call.canal === 'verificarAtualizacao' && call.args[0] === true));
  await page.evaluate(() => window.api.__emitirProgresso({ atual: '0.11.2-ci.9.1', versao: '0.11.2-ci.9.2', percent: 42 }));
  await panel.getByRole('progressbar', { name: 'Download progress' }).waitFor();
  assert.equal(await panel.getByRole('progressbar').getAttribute('value'), '42');
  assert.ok(await action.isDisabled());
  await page.evaluate(() => {
    window.api.__setResposta('verificarAtualizacao', { ok: true, data: { disponivel: true, atual: '0.11.2-ci.9.1', versao: '0.11.2-ci.9.2', pronto: true } });
    window.api.__liberarResposta('verificarAtualizacao');
  });
  const install = panel.getByRole('button', { name: 'Install Update' });
  await install.waitFor();
  const installs = () => page.evaluate(() => window.api.__chamadas().filter(({ canal }) => canal === 'instalarAtualizacao').length);
  assert.equal(await installs(), 0);
  await install.click();
  await page.waitForFunction(() => window.api.__chamadas().some(({ canal }) => canal === 'instalarAtualizacao'));
  assert.equal(await installs(), 1);
  await page.reload();
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  assert.equal(await appearance.inputValue(), 'dark');
  await page.evaluate(() => {
    window.api.__setResposta('verificarAtualizacao', { ok: false, error: 'Download SHA-256 does not match' });
  });
  await action.click();
  await panel.getByRole('alert').getByText('Download SHA-256 does not match').waitFor();
  assert.equal(await installs(), 0);
  assert.equal(await install.count(), 0);
  await page.getByRole('button', { name: 'Back to sign-in' }).click();
  await page.locator('#telaLogin').waitFor();
  console.log('Playwright: Updates navigation, light and dark themes, persistence, progress and verification passed');
}, ['--update-probe']).catch((error) => { console.error(error); process.exitCode = 1; });
