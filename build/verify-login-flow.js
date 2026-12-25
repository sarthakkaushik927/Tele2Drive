// Loads the real renderer in a hidden window and checks the login flow states.
// Run: node_modules/electron/dist/electron.exe build/verify-login-flow.js
'use strict';
const { withAppPage } = require('./electron-ui');

const PROBE = `(async () => {
  const { render } = await import('./bundle.js');
  const el = (id) => document.getElementById(id);
  const vis = (id) => !el(id).classList.contains('oculto');
  const nav = document.querySelector('nav');
  const out = {};
  const base = { status: 'desconectado', hasApi: false, variante: 'public', user: null, qr: null, sync: { pastas: [] }, stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: ['T', 'U'], letter: 'T', previas: null, cifra: null, apiKey: null, winfsp: true, channel: null, activity: [], log: [] };

  // 1) public build, first run: nothing but the key form, no nav in the header
  render({ ...base });
  out.publicFirstRun = {
    navHidden: nav.classList.contains('oculto'),
    setupMode: el('telaLogin').classList.contains('modo-chave'),
    keyForm: vis('passoChave'),
    qrHidden: !vis('passoQr'),
    tabsHidden: !vis('abas'),
    changeKeyHidden: !vis('linhaTrocarChave'),
    loginScreen: vis('telaLogin'),
  };

  // 2) public build after the key was saved: QR login, still no nav, escape hatch present
  render({ ...base, hasApi: true });
  out.publicWithKey = {
    navHidden: nav.classList.contains('oculto'),
    setupMode: el('telaLogin').classList.contains('modo-chave'),
    keyFormHidden: !vis('passoChave'),
    qr: vis('passoQr'),
    tabs: vis('abas'),
    changeKey: vis('linhaTrocarChave'),
  };

  // 3) personal build (key built in): same QR screen, no change-key link
  render({ ...base, hasApi: true, variante: 'personal' });
  out.personalFirstRun = {
    navHidden: nav.classList.contains('oculto'),
    qr: vis('passoQr'),
    changeKeyHidden: !vis('linhaTrocarChave'),
    setupMode: el('telaLogin').classList.contains('modo-chave'),
  };

  // 4) signed in: full header with Drive / Sync / Settings / Log
  render({ ...base, status: 'conectado', hasApi: true, user: { name: 'Tester' }, sync: { pastas: [] } });
  out.signedIn = {
    nav: !nav.classList.contains('oculto'),
    navButtons: [...document.querySelectorAll('.nav')].filter((b) => !b.classList.contains('oculto')).map((b) => b.textContent),
    driveScreen: vis('telaUnidade'),
    setupMode: el('telaLogin').classList.contains('modo-chave'),
  };

  // 5) "Change app key" from the login screen brings the form back
  const comChave = { ...base, hasApi: true };
  window.api.__setEstado(comChave);
  render(comChave);
  el('btTrocarChave').click();
  await new Promise((r) => setTimeout(r, 80));   // the click re-reads the state through IPC
  out.changeKey = {
    keyForm: vis('passoChave'),
    qrHidden: !vis('passoQr'),
    cancelVisible: vis('btCancelarChave'),
    changeKeyHidden: !vis('linhaTrocarChave'),
  };

  // 6) wrong key: Telegram refuses, the error shows up in the form, nothing gets saved
  window.api.__setResposta('validarChaveApi', { ok: false, error: 'Telegram refused this app key (API_ID_INVALID). Check api_id and api_hash at my.telegram.org.' });
  window.api.__setEstado(base);
  render({ ...base });
  el('apiIdLogin').value = '2147483647';
  el('apiHashLogin').value = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  el('btSalvarChaveLogin').click();
  await new Promise((r) => setTimeout(r, 150));
  out.badKey = {
    erroVisivel: vis('erroChave'),
    erroMencionaApiId: el('erroChave').textContent.includes('API_ID_INVALID'),
    formMasih: vis('passoChave'),
    qrHidden: !vis('passoQr'),
    campoPreservado: el('apiIdLogin').value === '2147483647',
  };

  // 7) connection step: owns the login screen until a connection is chosen, and no QR starts before
  const espera = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  const chamadas = (canal) => window.api.__chamadas().filter((c) => c.canal === canal);
  const linhas = () => [...document.querySelectorAll('#listaConexoes .con')];
  const con = (id, extra) => ({ id, type: 'socks5', host: id + '.example', port: 1080, username: '', temSegredo: false, descricao: 'SOCKS5 proxy ' + id + '.example:1080', ativa: false, teste: null, ...extra });
  const direta = { id: 'direta', type: 'none', host: '', port: 0, username: '', temSegredo: false, descricao: 'Direct connection', ativa: true, teste: null };
  const novo = { ativa: 'direta', lista: [direta, con('a'), con('b')] };
  el('btCancelarChave').click();
  await espera();
  window.api.__setResposta('conexoes', { ok: true, data: { ...novo, escolhida: false } });
  const semEscolha = { ...base, conexaoEscolhida: false, conexoes: novo };
  window.api.__setEstado(semEscolha);
  window.api.__limparChamadas();
  render(semEscolha);
  await espera();
  out.connectionNoKey = { step: !!el('passoConexao'), keyHidden: !vis('passoChave'), title: document.querySelector('#telaLogin h1').textContent, noCancel: !el('btVoltarConexao') };
  render({ ...semEscolha, hasApi: true });
  window.api.__emitirEstado({ ...semEscolha, hasApi: true });
  await espera(400);
  out.connectionFirst = {
    step: !!el('passoConexao'), qrHidden: !vis('passoQr'), tabsHidden: !vis('abas'), lineHidden: !vis('linhaConexao'),
    changeKeyHidden: !vis('linhaTrocarChave'), noQrCall: chamadas('qrIniciar').length === 0,
    rows: linhas().map((l) => l.dataset.conexao), directNotRemovable: !linhas()[0].querySelector('[data-acao=remover]'),
    noFastestYet: el('btMaisRapida').disabled, checked: document.querySelector('input[name=conexao]:checked').value,
  };

  // 8) test all, per-row results, fastest, then Continue applies it and the login goes on
  const testada = { ativa: 'direta', lista: [
    { ...direta, teste: { estado: 'falhou', erro: 'No answer in 10 s', em: 1 } },
    con('a', { teste: { estado: 'ok', ms: 240.4, em: 1 } }), con('b', { teste: { estado: 'ok', ms: 85, em: 1 } }),
  ] };
  window.api.__pausarResposta('testarConexoes');
  window.api.__setResposta('testarConexoes', { ok: true, data: { ...testada, escolhida: false } });
  el('btTestarProxy').click();
  await espera(60);
  const durante = { disabled: el('btTestarProxy').disabled, status: el('conexoesStatus').textContent };
  window.api.__liberarResposta('testarConexoes');
  await espera();
  out.connectionTest = {
    allIds: chamadas('testarConexoes')[0].args.length === 0, during: durante,
    results: linhas().map((l) => l.querySelector('.tag').textContent), error: linhas()[0].querySelector('.con-erro').textContent,
    status: el('conexoesStatus').textContent,
  };
  el('btMaisRapida').click();
  await espera(60);
  out.connectionUse = { picked: document.querySelector('input[name=conexao]:checked').value, notAppliedYet: chamadas('usarConexao').length === 0 };
  const escolhida = { ...base, hasApi: true, conexaoEscolhida: true, conexoes: { ativa: 'b', lista: testada.lista.map((x) => ({ ...x, ativa: x.id === 'b' })) } };
  window.api.__setEstado(escolhida);
  window.api.__setResposta('usarConexao', { ok: true, data: { proxy: 'SOCKS5 proxy b.example:1080', reconectado: false } });
  el('btContinuarConexao').click();
  await espera(400);
  Object.assign(out.connectionUse, {
    sent: chamadas('usarConexao')[0].args, closed: !el('passoConexao'), qr: vis('passoQr'), qrCalls: chamadas('qrIniciar').length,
    current: el('conexaoAtual').textContent,
  });

  // 9) reachable again from the login screen: the waiting QR stops, Cancel brings a new one
  const comQr = { ...escolhida, status: 'aguardando-qr', qr: { dataUrl: 'data:image/png;base64,AA==' } };
  window.api.__setEstado(escolhida);
  render(comQr);
  window.api.__limparChamadas();
  el('btConexao').click();
  await espera();
  out.connectionAgain = { step: !!el('passoConexao'), focusKept: document.activeElement.name === 'conexao', qrHidden: !vis('passoQr'), qrStopped: chamadas('qrCancelar').length === 1, noQrCall: chamadas('qrIniciar').length === 0 };
  el('btVoltarConexao').click();
  await espera(400);
  Object.assign(out.connectionAgain, { back: !el('passoConexao') && vis('passoQr'), qrRestarted: chamadas('qrIniciar').length, nothingChanged: chamadas('usarConexao').length === 0 });

  // 10) a refused connection keeps the step open; a saved login is never interrupted by it
  window.api.__setEstado({ ...semEscolha, hasApi: true });
  render({ ...semEscolha, hasApi: true });
  window.api.__limparChamadas();
  window.api.__setResposta('usarConexao', { ok: false, error: 'Wait for uploads' });
  el('btContinuarConexao').click();
  await espera();
  out.connectionRefused = { step: !!el('passoConexao'), noQrCall: chamadas('qrIniciar').length === 0 };
  render({ ...semEscolha, hasApi: true, status: 'reconectando' });
  out.connectionRefused.savedLogin = !el('passoConexao') && vis('passoReconectando') && vis('linhaConexao');
  render({ ...semEscolha, hasApi: true, status: 'aguardando-codigo' });
  out.connectionRefused.codeStep = !el('passoConexao') && vis('passoCod') && !vis('linhaConexao');

  return out;
})().catch((e) => ({ erro: String((e && e.stack) || e) }))`;

withAppPage(async (page) => {
  const out = await page.evaluate(PROBE);
  if (out?.erro) throw new Error(out.erro);
  const esperado = {
    publicFirstRun: { navHidden: true, setupMode: true, keyForm: true, qrHidden: true, tabsHidden: true, changeKeyHidden: true, loginScreen: true },
    publicWithKey: { navHidden: true, setupMode: false, keyFormHidden: true, qr: true, tabs: true, changeKey: true },
    personalFirstRun: { navHidden: true, qr: true, changeKeyHidden: true, setupMode: false },
    signedIn: { nav: true, navButtons: ['Drive', 'Sync', 'Settings', 'Log', 'Updates'], driveScreen: true, setupMode: false },
    changeKey: { keyForm: true, qrHidden: true, cancelVisible: true, changeKeyHidden: true },
    badKey: { erroVisivel: true, erroMencionaApiId: true, formMasih: true, qrHidden: true, campoPreservado: true },
    connectionNoKey: { step: true, keyHidden: true, title: 'Choose your connection', noCancel: true },
    connectionFirst: { step: true, qrHidden: true, tabsHidden: true, lineHidden: true, changeKeyHidden: true, noQrCall: true, rows: ['direta', 'a', 'b'], directNotRemovable: true, noFastestYet: true, checked: 'direta' },
    connectionTest: { allIds: true, during: { disabled: true, status: 'Tested 0 of 3' }, results: ['Failed', 'Works · 240 ms', 'Works · 85 ms'], error: 'No answer in 10 s', status: 'Fastest: SOCKS5 proxy b.example:1080' },
    connectionUse: { picked: 'b', notAppliedYet: true, sent: ['b'], closed: true, qr: true, qrCalls: 1, current: 'SOCKS5 proxy b.example:1080' },
    connectionAgain: { step: true, focusKept: true, qrHidden: true, qrStopped: true, noQrCall: true, back: true, qrRestarted: 1, nothingChanged: true },
    connectionRefused: { step: true, noQrCall: true, savedLogin: true, codeStep: true },
  };

  let falhas = 0;
  for (const [caso, campos] of Object.entries(esperado)) {
    for (const [campo, valor] of Object.entries(campos)) {
      const real = out[caso] && out[caso][campo];
      const ok = JSON.stringify(real) === JSON.stringify(valor);
      if (!ok) { falhas++; console.log(`FAIL ${caso}.${campo}: esperado ${JSON.stringify(valor)}, veio ${JSON.stringify(real)}`); }
    }
  }
  if (!falhas) console.log('ALL OK: login flow states behave as specified');
  else console.log(`${falhas} check(s) failed`);
  if (falhas) throw new Error('Electron test assertions failed');
}).catch((error) => { console.error(error); process.exitCode = 1; });
