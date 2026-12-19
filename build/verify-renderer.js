// Loads the real React renderer in a hidden window (stub preload, no engine) and checks the
// behaviour that moved from the old imperative controller into typed components:
// navigation, transfers, the letter picker, folders, chats, options, toasts, the log, and that
// pushed engine states are coalesced per frame and ignored while the window is hidden.
// Run: electron build/verify-renderer.js
'use strict';
const path = require('path');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();
// Hidden probe window with local files only; some CI and agent sandboxes cannot start Chromium's own sandbox.
app.commandLine.appendSwitch('no-sandbox');
const timeout = setTimeout(() => { console.error('UI probe timed out'); app.exit(1); }, 45000);
timeout.unref();

const PROBE = `(async () => {
  const { render } = await import('./bundle.js');
  const el = (id) => document.getElementById(id);
  const vis = (id) => !el(id).classList.contains('oculto');
  const espera = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  // Types into a React-controlled field the way a user would (value setter + input event).
  const digitar = (id, v) => {
    const e = el(id);
    const proto = e instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, v);
    e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  };
  const nav = (tela) => document.querySelector('.nav[data-tela="' + tela + '"]').click();
  const chamadas = (canal) => window.api.__chamadas().filter((c) => c.canal === canal);
  let oculto = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });

  const out = {};
  const base = { status: 'conectado', hasApi: true, variante: 'public', user: { name: 'Tester' }, qr: null,
    sync: { pastas: [], auto: true, modo: 'intervalo', intervaloMin: 15, horario: '03:00', marcadas: 0 },
    stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: ['T', 'U', 'X'], letter: 'U', previas: null,
    cifra: { ligado: false, existe: false, desbloqueada: false, precisaSenha: false }, apiKey: { source: 'builtin', apiId: 1 },
    winfsp: true, channel: { title: 'My channel' }, activity: [], log: [], platform: 'win32', versao: '9.9.9',
    proxy: { type: 'socks5', host: '1.2.3.4', port: 1080, username: 'bob', temSegredo: true, descricao: 'SOCKS5 proxy 1.2.3.4:1080 (with login)' } };
  await espera(200);   // let the initial estado/update requests settle

  // 1) drive screen: header, letter picker, transfers with progress bars
  render({ ...base, activity: [
    { type: 'enviando', name: 'big.iso', done: 512 * 1024 * 1024, total: 1024 * 1024 * 1024 },
    { type: 'baixando', name: 'clip.mp4', done: 10 * 1024 * 1024 },
  ] });
  const itens = [...document.querySelectorAll('#atividade .item')];
  out.drive = {
    screen: vis('telaUnidade'),
    user: el('usuario').textContent,
    footer: el('versaoApp').textContent,
    letters: [...el('letra').options].map((o) => o.value),
    letter: el('letra').value,
    items: itens.length,
    firstName: itens[0] && itens[0].querySelector('.nome').textContent,
    firstText: itens[0] && itens[0].children[2].textContent,
    firstBar: itens[0] && itens[0].querySelector('.barra i').style.width,
    secondText: itens[1] && itens[1].children[2].textContent,
    channel: el('nomeCanal').textContent,
  };

  // 2) pushed states are coalesced: 40 pushes in one go commit once, with the newest values
  window.api.__limparChamadas();
  let mutacoes = 0;
  const obs = new MutationObserver((m) => { mutacoes += m.length; });
  obs.observe(el('nArq'), { childList: true, characterData: true, subtree: true });
  for (let i = 1; i <= 40; i++) window.api.__emitirEstado({ ...base, stats: { bytes: i * 1024, files: i, dirs: 1 } });
  const antes = el('nArq').textContent;
  await espera(400);
  obs.disconnect();
  out.coalesced = { syncBefore: antes, after: el('nArq').textContent, commits: mutacoes <= 2 };

  // 3) hidden (closed to the tray): pushes do no work; the newest one shows when visible again
  oculto = true;
  document.dispatchEvent(new Event('visibilitychange'));
  for (let i = 0; i < 20; i++) window.api.__emitirEstado({ ...base, stats: { bytes: 0, files: 900 + i, dirs: 1 } });
  await espera(400);
  const escondido = el('nArq').textContent;
  oculto = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await espera(400);
  out.hidden = { whileHidden: escondido, afterShow: el('nArq').textContent };

  // 4) a failed action reports in the toast and re-enables its button
  window.api.__setResposta('montar', { ok: false, error: 'boom: mount failed' });
  el('btMontar').click();
  await espera();
  out.mountError = {
    toast: el('toast').textContent, toastVisible: vis('toast'), toastErro: el('toast').classList.contains('erro'),
    enabled: !el('btMontar').disabled, letterSent: (chamadas('montar')[0] || { args: [] }).args[0],
  };

  // 5) errors pushed by the main process show in the toast too
  window.api.__emitirErro('Telegram did not answer');
  await espera();
  out.pushedError = { toast: el('toast').textContent };

  // 6) sync screen: folders, chat list loaded once, filter, bulk uncheck, save selection
  window.api.__setResposta('conversas', { ok: true, data: [
    { key: 's', title: 'Saved Messages', kind: 'salvas', ref: 1, on: true },
    { key: 'g', title: 'Family group', kind: 'grupo', ref: 2, on: true, jaSincronizada: true },
    { key: 'c', title: 'News channel', kind: 'canal', ref: 3, on: false, criador: true },
  ] });
  render({ ...base, sync: { ...base.sync, pastas: [
    { chave: 'a', path: '/Docs', arquivos: 3 },
    { chave: 'b', path: '/Old', title: 'Old stuff', arquivos: 0, off: true },
  ] } });
  window.api.__limparChamadas();
  nav('sync');
  await espera(200);
  const rows = () => [...document.querySelectorAll('#listaConv .conv')];
  out.sync = {
    screen: vis('telaSync'), driveHidden: !vis('telaUnidade'),
    navActive: document.querySelector('.nav.ativo').dataset.tela,
    loadedOnce: chamadas('conversas').length,
    chats: rows().length,
    groupTag: rows()[1] && rows()[1].querySelector('.tag').textContent,
    folders: document.querySelectorAll('#listaPastas .conv').length,
    oldTag: document.querySelectorAll('#listaPastas .conv')[1].querySelector('.tag').textContent,
  };
  digitar('filtroConv', 'news');
  await espera(50);
  out.sync.filtered = rows().map((r) => r.querySelector('.t').textContent);
  digitar('filtroConv', '');
  el('btDesmarcar').click();
  el('btSalvarConv').click();
  await espera();
  const salvo = chamadas('salvarSync')[0];
  out.sync.savedAllOff = !!salvo && salvo.args[0].conversas.length === 3 && salvo.args[0].conversas.every((c) => c.on === false);
  [...document.querySelectorAll('#listaPastas button')].find((b) => b.textContent === 'Bring back').click();
  await espera();
  out.sync.broughtBack = (chamadas('reativarPasta')[0] || { args: [] }).args[0];
  digitar('syncModo', 'horario');
  await espera(50);
  out.sync.schedule = { timeVisible: vis('lblHorario'), intervalHidden: !vis('lblIntervalo') };
  // an engine tick must not overwrite the schedule the user is editing
  render({ ...base });
  out.sync.scheduleKept = el('syncModo').value;
  nav('unidade'); nav('sync');
  await espera(150);
  out.sync.notReloaded = chamadas('conversas').length;

  // 7) options: loaded when the tab opens, saved with the edited values
  window.api.__setResposta('opcoes', { ok: true, data: { autoMount: true, autoStart: false, platform: 'win32', cacheSizeGB: 10,
    volumeLabel: 'MyDrive', modoEnvio: 'direto', cachePreviasMB: 300, pastaCache: 'D:/cache' } });
  window.api.__limparChamadas();
  window.api.__setResposta('proxy', { ok: true, data: { type: 'socks5', host: '1.2.3.4', port: 1080, username: 'bob', temSegredo: true, descricao: 'SOCKS5 proxy 1.2.3.4:1080 (with login)' } });
  nav('opcoes');
  await espera(200);
  out.options = {
    screen: vis('telaOpcoes'), loaded: chamadas('opcoes').length,
    label: el('optVolumeLabel').value, autoMount: el('optAutoMount').checked,
    cacheHidden: !vis('lblCache'), previas: el('optPrevias').value,
    folder: el('infoPastaCache').textContent,
  };
  digitar('optVolumeLabel', 'Renamed');
  document.querySelector('input[name=modoEnvio][value=cache]').click();
  await espera(50);
  out.options.cacheShown = vis('lblCache');
  digitar('optCache', '20');
  el('btPastaPadrao').click();
  await espera(50);
  out.options.folderPending = el('infoPastaCache').textContent;
  el('btSalvarOpc').click();
  await espera(200);
  const opc = (chamadas('salvarOpcoes')[0] || { args: [{}] }).args[0];
  out.options.saved = { volumeLabel: opc.volumeLabel, modoEnvio: opc.modoEnvio, cacheSizeGB: opc.cacheSizeGB, cachePreviasMB: opc.cachePreviasMB, pastaCache: opc.pastaCache, autoMount: opc.autoMount };
  out.options.reloaded = chamadas('opcoes').length;
  out.options.noThumbnails = !('miniaturas' in opc) && !document.querySelector('#optMiniaturas, #infoMiniaturas');

  // 7b) proxy card (#10/#11): loaded with the options, secrets only in password inputs
  out.proxy = {
    loaded: chamadas('proxy').length > 0, type: el('proxyTipo').value, host: el('proxyHost').value, port: el('proxyPorta').value,
    user: el('proxyUsuario').value, socks: vis('proxySocks'), mtprotoHidden: !vis('proxyMtproto'),
    keepsSecret: el('proxySenha').placeholder.includes('leave empty'), now: el('proxyAtual').textContent,
    fakeTlsNote: el('proxyMtproto').textContent.includes('FakeTLS'),
  };
  window.api.__setResposta('lerLinkProxy', { ok: true, data: { type: 'mtproto', host: 'p.example', port: 443, secret: 'dd00ff' } });
  window.api.__limparChamadas();
  el('proxyLink').value = 'tg://proxy?server=p.example&port=443&secret=dd00ff';
  el('btProxyLink').click();
  await espera();
  out.proxyLink = {
    sent: (chamadas('lerLinkProxy')[0] || { args: [] }).args[0], type: el('proxyTipo').value, host: el('proxyHost').value,
    port: el('proxyPorta').value, secret: el('proxySegredo').value, linkCleared: el('proxyLink').value === '', mtproto: vis('proxyMtproto'),
  };
  el('btTestarProxy').click();
  await espera();
  out.proxyLink.tested = (chamadas('testarProxy')[0] || { args: [] }).args[0];
  window.api.__setResposta('salvarProxy', { ok: false, error: 'FakeTLS (ee) proxy secrets are not supported yet' });
  el('btSalvarProxy').click();
  await espera();
  out.proxySaveError = { shown: vis('proxyErro'), text: el('proxyErro').textContent, secretKept: el('proxySegredo').value };
  window.api.__setResposta('salvarProxy', { ok: true, data: { proxy: 'MTProto proxy p.example:443', reconectado: true } });
  window.api.__limparChamadas();
  el('btSalvarProxy').click();
  await espera(200);
  out.proxySaved = {
    errorHidden: !vis('proxyErro'), secretCleared: el('proxySegredo').value === '', toast: el('toast').textContent,
    reloaded: chamadas('proxy').length, noQrWhenSignedIn: chamadas('qrIniciar').length === 0,
  };
  digitar('proxyTipo', 'none');
  await espera(50);
  out.proxySaved.none = !vis('proxyMtproto') && !vis('proxySocks');
  window.api.__limparChamadas();
  el('btSalvarProxy').click();
  await espera();
  out.proxySaved.direct = (chamadas('salvarProxy')[0] || { args: [] }).args[0];

  // 8) encryption card follows the engine state; #12 plaintext-cache warning while on
  render({ ...base, cifra: { ligado: false, existe: false, desbloqueada: false, precisaSenha: false } });
  out.cifraNew = { newShown: vis('cifraNova'), note: el('avisoCacheCifraNova').textContent.includes('BitLocker'), warnHidden: !vis('avisoCacheCifra') };
  render({ ...base, cifra: { ligado: false, existe: true, desbloqueada: true, precisaSenha: false } });
  out.cifraOff = { warnHidden: !vis('avisoCacheCifra') };
  render({ ...base, cifra: { ligado: true, existe: true, desbloqueada: true, precisaSenha: false } });
  out.cifra = { warn: vis('avisoCacheCifra') && el('avisoCacheCifra').textContent.includes('unencrypted in the local cache'), active: vis('cifraAtiva'), newHidden: !vis('cifraNova'), checked: el('optCifrar').checked, status: el('cifraStatus').textContent.includes('On') };

  // 9) log screen
  render({ ...base, log: ['line one', 'line two'] });
  nav('registro');
  await espera(50);
  out.log = { screen: vis('telaRegistro'), text: el('log').textContent };

  // 10) signing out returns to the login screen and hides the nav
  render({ ...base, status: 'desconectado', user: null });
  out.signedOut = { login: vis('telaLogin'), navHidden: document.querySelector('nav').classList.contains('oculto'), logHidden: !vis('telaRegistro') };
  // connection settings are reachable before login, and the form exists once (Options unmounted it)
  out.loginProxy = { entry: vis('passoConexao'), closed: !el('formProxy') };
  el('btConexao').click();
  await espera();
  out.loginProxy.open = !!el('formProxy') && document.querySelectorAll('#proxyTipo').length === 1 && !!el('formProxy').closest('#telaLogin');
  render({ ...base, status: 'desconectado', user: null, hasApi: false });
  out.loginProxy.onKeyStep = vis('passoChave') && vis('passoConexao');
  // saving while a QR login waits restarts the QR through the new connection
  render({ ...base, status: 'aguardando-qr', user: null, qr: { dataUrl: 'data:image/png;base64,AA==' } });
  window.api.__limparChamadas();
  el('btSalvarProxy').click();
  await espera(200);
  out.loginProxy.qrRestarted = chamadas('qrIniciar').length;
  return out;
})().catch((e) => ({ erro: String((e && e.stack) || e) }))`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 800,
    webPreferences: { preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') console.log('[page]', e.message); });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  let out;
  try {
    out = await win.webContents.executeJavaScript(PROBE, true);
  } catch (e) {
    console.log('PROBE FAILED:', e.message);
    app.exit(1);
    return;
  }
  if (out && out.erro) { console.log('PROBE FAILED:', out.erro); app.exit(1); return; }

  const esperado = {
    drive: { screen: true, user: 'Signed in asTester', footer: 'v9.9.9', letters: ['T', 'U', 'X'], letter: 'U', items: 2, firstName: 'big.iso', firstText: '512.0 MB / 1.0 GB', firstBar: '50%', secondText: '10.0 MB', channel: 'My channel' },
    coalesced: { syncBefore: '0', after: '40', commits: true },
    hidden: { whileHidden: '40', afterShow: '919' },
    mountError: { toast: 'boom: mount failed', toastVisible: true, toastErro: true, enabled: true, letterSent: 'U' },
    pushedError: { toast: 'Telegram did not answer' },
    sync: {
      screen: true, driveHidden: true, navActive: 'sync', loadedOnce: 1, chats: 3, groupTag: 'Group · synced', folders: 2,
      oldTag: 'out of the drive', filtered: ['News channel'], savedAllOff: true, broughtBack: 'b',
      schedule: { timeVisible: true, intervalHidden: true }, scheduleKept: 'horario', notReloaded: 1,
    },
    options: {
      screen: true, loaded: 1, label: 'MyDrive', autoMount: true, cacheHidden: true, previas: '300', folder: 'D:/cache',
      cacheShown: true, folderPending: 'Default folder (click Save)',
      saved: { volumeLabel: 'Renamed', modoEnvio: 'cache', cacheSizeGB: 20, cachePreviasMB: 300, pastaCache: '', autoMount: true },
      reloaded: 2, noThumbnails: true,
    },
    proxy: { loaded: true, type: 'socks5', host: '1.2.3.4', port: '1080', user: 'bob', socks: true, mtprotoHidden: true, keepsSecret: true, now: 'Now: SOCKS5 proxy 1.2.3.4:1080 (with login)', fakeTlsNote: true },
    proxyLink: { sent: 'tg://proxy?server=p.example&port=443&secret=dd00ff', type: 'mtproto', host: 'p.example', port: '443', secret: 'dd00ff', linkCleared: true, mtproto: true,
      tested: { type: 'mtproto', host: 'p.example', port: 443, secret: 'dd00ff' } },
    proxySaveError: { shown: true, text: 'FakeTLS (ee) proxy secrets are not supported yet', secretKept: 'dd00ff' },
    proxySaved: { errorHidden: true, secretCleared: true, toast: 'Connection settings saved: MTProto proxy p.example:443. Reconnected.', reloaded: 1, noQrWhenSignedIn: true, none: true, direct: { type: 'none' } },
    cifraNew: { newShown: true, note: true, warnHidden: true },
    cifraOff: { warnHidden: true },
    cifra: { warn: true, active: true, newHidden: true, checked: true, status: true },
    log: { screen: true, text: 'line one\nline two' },
    signedOut: { login: true, navHidden: true, logHidden: true },
    loginProxy: { entry: true, closed: true, open: true, onKeyStep: true, qrRestarted: 1 },
  };

  let falhas = 0;
  for (const [caso, campos] of Object.entries(esperado)) {
    for (const [campo, valor] of Object.entries(campos)) {
      const real = out[caso] && out[caso][campo];
      if (JSON.stringify(real) !== JSON.stringify(valor)) { falhas++; console.log(`FAIL ${caso}.${campo}: expected ${JSON.stringify(valor)}, got ${JSON.stringify(real)}`); }
    }
  }
  if (!falhas) console.log('ALL OK: React renderer navigation, actions and throttled state updates behave as specified');
  else console.log(`${falhas} check(s) failed`);
  app.exit(falhas ? 1 : 0);
}).catch((e) => { console.error('Could not load UI probe:', e.message); app.exit(1); });
