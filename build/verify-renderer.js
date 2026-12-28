// Loads the real React renderer in a hidden window (stub preload, no engine) and checks the
// behaviour that moved from the old imperative controller into typed components:
// navigation, transfers, the letter picker, folders, chats, settings, storage, connections, toasts, the log, and that
// pushed engine states are coalesced per frame and ignored while the window is hidden.
// Run: node build/verify-renderer.js
'use strict';
const { withAppPage } = require('./electron-ui');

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
    { id: 'u1', type: 'enviando', name: 'big.iso', path: '/big.iso', done: 512 * 1024 * 1024, total: 1024 * 1024 * 1024, estado: 'ativa', velocidade: 0 },
    { id: 'd1', type: 'baixando', name: 'clip.mp4', path: '/clip.mp4', done: 10 * 1024 * 1024, estado: 'ativa', velocidade: 0 },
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

  // 1b) transfer controls: speed and time left, pause/resume one or all, cancel asks first, recent list
  const MB = 1024 * 1024;
  const envio = (id, extra) => ({ id, type: 'enviando', name: id + '.bin', path: '/' + id + '.bin', done: 100 * MB, total: 700 * MB, estado: 'ativa', velocidade: 5 * MB, ...extra });
  const botao = (id, a) => document.querySelector('[data-transferencia=' + id + '] [data-acao=' + a + ']');
  window.api.__limparChamadas();
  render({ ...base, activity: [envio('a'), envio('b', { estado: 'pausada', velocidade: 0 }), envio('c', { estado: 'fila', done: 0, velocidade: 0 })], transferencias: { todas: false, recentes: [
    { id: 'r1', name: 'ok.bin', path: '/ok.bin', bytes: MB, estado: 'feito', em: 1 }, { id: 'r2', name: 'cut.bin', path: '/cut.bin', bytes: MB, estado: 'interrompida', em: 1 } ] } });
  out.transfers = {
    text: document.querySelector('[data-transferencia=a] .situacao').textContent, summary: el('resumoTransf').textContent,
    states: [...document.querySelectorAll('#atividade .tipo')].map((x) => x.textContent), noticeHidden: !vis('avisoPausa'),
    recent: [...document.querySelectorAll('#enviosRecentes .tipo')].map((x) => x.textContent),
  };
  botao('a', 'pausar').click(); botao('b', 'pausar').click();
  await espera(60);
  const confirmar = window.confirm;
  window.confirm = () => false;
  botao('a', 'cancelar').click();
  await espera(60);
  out.transfers.cancelNeedsYes = chamadas('cancelarTransferencia').length === 0;
  window.confirm = () => true;
  botao('a', 'cancelar').click();
  el('btPausarTudo').click();
  await espera(60);
  el('btContinuarTudo').click();
  el('btLimparRecentes').click();
  await espera(60);
  window.confirm = confirmar;
  out.transfers.sent = window.api.__chamadas().filter((c) => /Transferencia|Tudo|Recentes/.test(c.canal)).map((c) => [c.canal, ...c.args].join(' '));
  render({ ...base, activity: [envio('b', { estado: 'pausada', velocidade: 0 })], transferencias: { todas: true, recentes: [] } });
  out.transfers.allPaused = { notice: vis('avisoPausa'), pauseOff: el('btPausarTudo').disabled, resumeOn: !el('btContinuarTudo').disabled, noRecent: !el('enviosRecentes') };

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

  // 7) settings: one section at a time, loaded when the tab opens, each Save sends its own fields
  const secao = async (nome) => { document.querySelector('.secao[data-secao=' + nome + ']').click(); await espera(60); };
  const abertas = () => [...document.querySelectorAll('.secao-corpo')].filter((x) => !x.classList.contains('oculto')).map((x) => x.id);
  const enviado = () => (chamadas('salvarOpcoes').at(-1) || { args: [{}] }).args[0];
  window.api.__setResposta('opcoes', { ok: true, data: { autoMount: true, autoStart: false, platform: 'win32', cacheSizeGB: 10,
    volumeLabel: 'MyDrive', modoEnvio: 'direto', cachePreviasMB: 300, pastaCache: 'D:/cache', apagarAposEnvio: true } });
  window.api.__limparChamadas();
  nav('opcoes');
  await espera(200);
  out.settings = {
    screen: vis('telaOpcoes'), loaded: chamadas('opcoes').length,
    sections: [...document.querySelectorAll('.secao')].map((b) => b.textContent), open: abertas(),
    label: el('optVolumeLabel').value, autoMount: el('optAutoMount').checked,
  };
  digitar('optVolumeLabel', 'Renamed');
  await secao('envios');
  out.settings.switched = abertas();
  out.settings.current = document.querySelector('.secao[aria-current]').dataset.secao;
  out.settings.cacheHidden = !vis('lblCache');
  out.settings.deleteCopyOn = el('optApagarAposEnvio').checked;
  document.querySelector('input[name=modoEnvio][value=cache]').click();
  el('optApagarAposEnvio').click();
  await espera(50);
  out.settings.cacheShown = vis('lblCache');
  digitar('optCache', '20');
  el('btSalvarOpc').click();
  await espera(200);
  out.settings.savedUploads = enviado();
  await secao('geral');
  out.settings.otherEditKept = el('optVolumeLabel').value;   // saving Uploads must not drop it
  el('btSalvarGeral').click();
  await espera(200);
  out.settings.savedGeneral = enviado();
  out.settings.noThumbnails = !document.querySelector('#optMiniaturas, #infoMiniaturas');

  // 7b) storage: usage per category, clearing one or all, uploads in the queue are kept
  const GB = 1024 ** 3;
  const uso = { upload: { bytes: 2 * GB, arquivos: 5, pendentes: 2, pendentesBytes: GB }, previas: { bytes: GB, arquivos: 1 }, temporarios: { bytes: 0, arquivos: 0 }, atualizacoes: { bytes: GB, arquivos: 2 }, total: 4 * GB };
  const usoDepois = { ...uso, upload: { bytes: GB, arquivos: 2, pendentes: 2, pendentesBytes: GB }, previas: { bytes: 0, arquivos: 0 }, atualizacoes: { bytes: 0, arquivos: 0 }, total: GB };
  window.api.__setResposta('usoCache', { ok: true, data: uso });
  await secao('armazenamento');
  await espera();
  const cat = (n) => document.querySelector('[data-uso=' + n + ']');
  out.storage = {
    total: el('usoTotal').textContent, rows: [...document.querySelectorAll('#usoLista .uso-valor')].map((x) => x.textContent),
    share: cat('upload').querySelector('.barra i').style.width, emptyDisabled: cat('temporarios').querySelector('button').disabled,
    pending: vis('usoPendentes') && el('usoPendentes').textContent, previas: el('optPrevias').value, folder: el('infoPastaCache').textContent,
  };
  window.api.__setResposta('limparCaches', { ok: true, data: { liberados: GB, pendentes: 0, uso } });
  cat('previas').querySelector('button').click();
  await espera();
  out.storage.oneSent = chamadas('limparCaches')[0].args[0];
  let pergunta = '';
  window.confirm = (m) => { pergunta = m; return false; };
  el('btLimparTudo').click();
  await espera();
  out.storage.cancelled = chamadas('limparCaches').length === 1;
  out.storage.askKeepsPending = pergunta.includes('2 files waiting to upload will be kept');
  window.confirm = () => true;
  window.api.__setResposta('limparCaches', { ok: true, data: { liberados: 3 * GB, pendentes: 2, uso: usoDepois, atualizacaoEmUso: true } });
  el('btLimparTudo').click();
  await espera();
  Object.assign(out.storage, { allSent: chamadas('limparCaches')[1].args[0], freed: el('usoResultado').textContent, totalAfter: el('usoTotal').textContent });
  window.api.__setResposta('limparCaches', { ok: false, error: 'Disk busy' });
  el('btLimparTudo').click();
  await espera();
  out.storage.failure = { toast: el('toast').textContent, noFreed: el('usoResultado').textContent === '', enabled: !el('btLimparTudo').disabled };
  el('btPastaPadrao').click();
  await espera(50);
  out.storage.folderPending = el('infoPastaCache').textContent;
  el('btSalvarArmazenamento').click();
  await espera(200);
  out.storage.saved = enviado();

  // 7c) connections (#10/#11): add many links or one by hand, test, switch, remove; no secrets kept
  const con = (id, extra) => ({ id, type: 'socks5', host: id + '.example', port: 1080, username: '', temSegredo: true, descricao: 'SOCKS5 proxy ' + id + '.example:1080', ativa: false, teste: null, ...extra });
  const direta = { id: 'direta', type: 'none', host: '', port: 0, username: '', temSegredo: false, descricao: 'Direct connection', ativa: false, teste: null };
  const conjunto = (ativa, ...ids) => ({ ativa, escolhida: true, lista: [direta, ...ids.map((i) => con(i))].map((x) => ({ ...x, ativa: x.id === ativa })) });
  window.api.__setResposta('conexoes', { ok: true, data: conjunto('a', 'a') });
  out.connection = { unmountedBefore: !el('formProxy') };
  await secao('conexao');
  await espera();
  const linha = (id) => document.querySelector('[data-conexao=' + id + ']');
  const acao = (id, a) => linha(id).querySelector('[data-acao=' + a + ']');
  Object.assign(out.connection, {
    rows: document.querySelectorAll('#listaConexoes .con').length, inUse: linha('a').textContent.includes('In use'),
    activeLocked: acao('a', 'usar').disabled && acao('a', 'remover').disabled,
    fakeTlsNote: el('proxyMtproto').textContent.includes('FakeTLS'),
  });
  window.api.__limparChamadas();
  const links = 'tg://proxy?server=p.example&port=443&secret=dd00ff\\nnot a link';
  window.api.__setResposta('adicionarConexoes', { ok: true, data: { ...conjunto('a', 'a', 'b'), adicionadas: 1, ignoradas: [{ linha: 'line 2', erro: 'Not a proxy link' }] } });
  el('proxyLink').value = links;
  el('btProxyLink').click();
  await espera();
  out.connectionAdd = {
    sent: chamadas('adicionarConexoes')[0].args[0] === links, rows: document.querySelectorAll('#listaConexoes .con').length,
    cleared: el('proxyLink').value === '', ignored: el('proxyIgnoradas').textContent,
  };
  digitar('proxyTipo', 'mtproto');
  await espera(50);
  out.connectionAdd.mtproto = vis('proxyMtproto') && !vis('proxySocks');
  el('proxyHost').value = 'm.example'; el('proxyPorta').value = '443'; el('proxySegredo').value = 'ee00';
  window.api.__setResposta('adicionarConexoes', { ok: false, error: 'FakeTLS (ee) proxy secrets are not supported yet' });
  el('btSalvarProxy').click();
  await espera();
  out.connectionAdd.error = { shown: vis('proxyErro'), text: el('proxyErro').textContent, kept: el('proxySegredo').value };
  window.api.__setResposta('adicionarConexoes', { ok: true, data: { ...conjunto('a', 'a', 'b', 'm'), adicionadas: 1, ignoradas: [] } });
  el('btSalvarProxy').click();
  await espera();
  out.connectionAdd.manual = { sent: chamadas('adicionarConexoes').at(-1).args[0], secretCleared: el('proxySegredo').value === '', errorHidden: !vis('proxyErro') };
  window.api.__setResposta('testarConexoes', { ok: true, data: conjunto('a', 'a', 'b', 'm') });
  acao('b', 'testar').click();
  await espera();
  window.api.__setResposta('usarConexao', { ok: true, data: { proxy: 'x', reconectado: true } });
  window.api.__setResposta('conexoes', { ok: true, data: conjunto('b', 'a', 'b', 'm') });
  acao('b', 'usar').click();
  await espera();
  out.connectionUse = {
    tested: chamadas('testarConexoes')[0].args[0], used: chamadas('usarConexao')[0].args[0], toast: el('toast').textContent,
    inUse: linha('b').textContent.includes('In use'), noQrWhenSignedIn: chamadas('qrIniciar').length === 0,
  };
  window.api.__setResposta('removerConexao', { ok: true, data: conjunto('b', 'b', 'm') });
  acao('a', 'remover').click();
  await espera();
  out.connectionUse.removed = chamadas('removerConexao')[0].args[0] === 'a' && !linha('a');
  // progress of a running test arrives with the pushed states
  const emTeste = conjunto('b', 'b', 'm');
  emTeste.lista[1].teste = { estado: 'testando', em: 1 };
  window.api.__emitirEstado({ ...base, conexoes: emTeste });
  await espera(400);
  out.connectionUse.progress = { row: linha('b').querySelector('.tag').textContent, allDisabled: el('btTestarProxy').disabled };
  await secao('cifra');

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
  // the connection manager is reachable before login, and exists once (Settings unmounted it)
  out.loginProxy = { entry: vis('linhaConexao'), closed: !el('formProxy') };
  el('btConexao').click();
  await espera();
  out.loginProxy.open = document.querySelectorAll('#proxyTipo').length === 1 && !!el('formProxy').closest('#telaLogin');
  // signing in while it is open closes it for the next sign-out
  render({ ...base });
  render({ ...base, status: 'desconectado', user: null });
  out.loginProxy.closedAfterLogin = !el('formProxy');
  return out;
})().catch((e) => ({ erro: String((e && e.stack) || e) }))`;

withAppPage(async (page) => {
  const out = await page.evaluate(PROBE);
  if (out?.erro) throw new Error(out.erro);
  const esperado = {
    drive: { screen: true, user: 'Signed in asTester', footer: 'v9.9.9', letters: ['T', 'U', 'X'], letter: 'U', items: 2, firstName: 'big.iso', firstText: '512.0 MB / 1.0 GB', firstBar: '50%', secondText: '10.0 MB', channel: 'My channel' },
    transfers: {
      text: '100.0 MB / 700.0 MB · 5.0 MB/s · 2 min left', summary: '2 running · 1 paused · ↑ 5.0 MB/s', states: ['Uploading', 'Paused', 'Waiting'], noticeHidden: true,
      recent: ['Uploaded', 'Interrupted'], cancelNeedsYes: true,
      sent: ['pausarTransferencia a', 'continuarTransferencia b', 'cancelarTransferencia a', 'pausarTudo', 'continuarTudo', 'limparRecentes'],
      allPaused: { notice: true, pauseOff: true, resumeOn: true, noRecent: true },
    },
    coalesced: { syncBefore: '0', after: '40', commits: true },
    hidden: { whileHidden: '40', afterShow: '919' },
    mountError: { toast: 'boom: mount failed', toastVisible: true, toastErro: true, enabled: true, letterSent: 'U' },
    pushedError: { toast: 'Telegram did not answer' },
    sync: {
      screen: true, driveHidden: true, navActive: 'sync', loadedOnce: 1, chats: 3, groupTag: 'Group · synced', folders: 2,
      oldTag: 'out of the drive', filtered: ['News channel'], savedAllOff: true, broughtBack: 'b',
      schedule: { timeVisible: true, intervalHidden: true }, scheduleKept: 'horario', notReloaded: 1,
    },
    settings: {
      screen: true, loaded: 1, sections: ['General', 'Connection', 'Uploads', 'Storage & cache', 'Encryption', 'Account & key'], open: ['secao-geral'],
      label: 'MyDrive', autoMount: true, switched: ['secao-envios'], current: 'envios', cacheHidden: true, deleteCopyOn: true, cacheShown: true,
      savedUploads: { modoEnvio: 'cache', cacheSizeGB: 20, apagarAposEnvio: false }, otherEditKept: 'Renamed',
      savedGeneral: { autoMount: true, autoStart: false, volumeLabel: 'Renamed' }, noThumbnails: true,
    },
    storage: {
      total: '4.0 GB', rows: ['2.0 GB5 files', '1.0 GB1 file', '0 B0 files', '1.0 GB2 files'], share: '50%', emptyDisabled: true,
      pending: '2 files (1.0 GB) waiting to upload. They stay on this computer until Telegram has them.', previas: '300', folder: 'D:/cache',
      oneSent: { previas: true }, cancelled: true, askKeepsPending: true, allSent: { upload: true, previas: true, temporarios: true, atualizacoes: true },
      freed: 'Freed 3.0 GB. 2 files waiting to upload were kept. The update being downloaded was kept.', totalAfter: '1.0 GB',
      failure: { toast: 'Disk busy', noFreed: true, enabled: true }, folderPending: 'Default folder (click Save)', saved: { cachePreviasMB: 300, pastaCache: '' },
    },
    connection: { unmountedBefore: true, rows: 2, inUse: true, activeLocked: true, fakeTlsNote: true },
    connectionAdd: {
      sent: true, rows: 3, cleared: true, ignored: '1 line was not addedline 2: Not a proxy link', mtproto: true,
      error: { shown: true, text: 'FakeTLS (ee) proxy secrets are not supported yet', kept: 'ee00' },
      manual: { sent: { type: 'mtproto', host: 'm.example', port: 443, secret: 'ee00' }, secretCleared: true, errorHidden: true },
    },
    connectionUse: {
      tested: ['b'], used: 'b', toast: 'Now using: SOCKS5 proxy b.example:1080. Reconnected.', inUse: true, noQrWhenSignedIn: true, removed: true,
      progress: { row: 'Testing…', allDisabled: true },
    },
    cifraNew: { newShown: true, note: true, warnHidden: true },
    cifraOff: { warnHidden: true },
    cifra: { warn: true, active: true, newHidden: true, checked: true, status: true },
    log: { screen: true, text: 'line one\nline two' },
    signedOut: { login: true, navHidden: true, logHidden: true },
    loginProxy: { entry: true, closed: true, open: true, closedAfterLogin: true },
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
  if (falhas) throw new Error('Electron test assertions failed');
}).catch((error) => { console.error(error); process.exitCode = 1; });
