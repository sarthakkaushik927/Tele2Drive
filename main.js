'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, nativeTheme, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Engine } = require('./src/engine');
const { validarChave } = require('./src/telegram');
const { parseProxyLink } = require('./src/proxy');
const { spawn } = require('child_process');
const { winfspInstalled, mountPath, normalizeVolumeLabel, killStaleRclone, limparConfigsRclone } = require('./src/mount');
const atualizacao = require('./src/atualizacao');

// The public build ships without an app key, so it keeps its own data folder: it can sit next
// to the personal build without sharing settings, login or index. This must run BEFORE the
// single-instance lock, because that lock is keyed on the userData path.
const VARIANTE = require('./package.json').variant;
if (VARIANTE === 'public') app.setPath('userData', app.getPath('userData') + '-public');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'Tele2Drive-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const isWindows = process.platform === 'win32';
const rcloneName = isWindows ? 'rclone.exe' : process.platform === 'darwin' ? `rclone-${process.arch}` : 'rclone';
const rclonePath = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'vendor', rcloneName);
const iconPath = path.join(__dirname, 'assets', isWindows ? 'icon.ico' : 'icon.png');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / DPAPI do Windows) ----------
// Login salvo à prova de falhas:
//  - segredos cifrados pelo Windows (DPAPI, só este usuário deste PC abre);
//  - se o DPAPI não estiver disponível, cifra com uma chave local (AES-256-GCM) em vez de texto puro;
//  - se a decifragem falhar uma vez, o valor original é mantido no arquivo (o login não se perde);
//  - cópia de segurança (config.json.bak) usada se o config.json corromper (ex.: queda de energia).
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra', 'proxySecret', 'conexoesSalvas']; // proxySecret: MTProto secret / SOCKS5 password; conexoesSalvas: saved proxies (JSON, with theirs)
const naoLidos = {}; // segredos que não consegui decifrar: preservados como estavam
// Registro em arquivo (dados\registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
// Buffered and async: every engine/rclone log line used to do a sync stat + append on the main
// process, which also serves the drive. Lines are flushed once a second (and synchronously on exit).
let regPendente = [];
let regTimer = null;
let regGravando = false;
let regTamanho = -1;
function registrarFlushSync() {
  clearTimeout(regTimer); regTimer = null;
  if (!regPendente.length) return;
  const txt = regPendente.join(''); regPendente = [];
  try { fs.appendFileSync(arqRegistro, txt); } catch {}
}
async function registrarFlush() {
  regTimer = null;
  if (regGravando || !regPendente.length) return;
  regGravando = true;
  const txt = regPendente.join(''); regPendente = [];
  try {
    if (regTamanho < 0) regTamanho = await fs.promises.stat(arqRegistro).then((st) => st.size, () => 0);
    if (regTamanho > 1024 * 1024) { await fs.promises.rename(arqRegistro, arqRegistro + '.1').catch(() => {}); regTamanho = 0; }
    await fs.promises.appendFile(arqRegistro, txt);
    regTamanho += Buffer.byteLength(txt);
  } catch {}
  regGravando = false;
  if (regPendente.length && !regTimer) regTimer = setTimeout(registrarFlush, 1000);
}
function registrar(line) {
  regPendente.push(line + '\r\n');
  if (regPendente.length > 2000) regPendente.splice(0, regPendente.length - 2000);
  if (!regTimer) regTimer = setTimeout(registrarFlush, 1000);
}

function chaveLocal() {
  const p = path.join(dataDir, 'chave-local.bin');
  try { const k = fs.readFileSync(p); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k);
  return k;
}
function cifrarSegredo(v) {
  if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(v).toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveLocal(), iv);
  const d = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return 'l1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function decifrarSegredo(enc) {
  if (enc.startsWith('l1:')) {
    const b = Buffer.from(enc.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', chaveLocal(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

function lerArquivoConfig() {
  for (const f of [configFile, configFile + '.bak']) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (f !== configFile) registrar('config.json unreadable: using the backup copy'); return j; }
    catch (e) { if (e.code !== 'ENOENT') registrar(`${path.basename(f)} unreadable: ${e.message}`); }
  }
  return {};
}

function loadConfig() {
  const raw = lerArquivoConfig();
  const cfg = { ...raw };
  registrar(`--- Starting v${app.getVersion()} (${app.isPackaged ? 'installed' : 'dev'}) data=${dataDir} encryption=${safeStorage.isEncryptionAvailable()}`);
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      try { cfg[k] = decifrarSegredo(raw[k + 'Enc']); registrar(`${k}: read (${cfg[k].length})`); }
      catch (e) { cfg[k] = ''; naoLidos[k] = raw[k + 'Enc']; registrar(`${k}: could NOT decrypt (kept in the file): ${e.message}`); }
      delete cfg[k + 'Enc'];
    } else if (raw[k]) registrar(`${k}: in plain text (will be encrypted)`);
  }
  return cfg;
}
function saveConfig(cfg) {
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Enc'] = cifrarSegredo(out[k]); delete naoLidos[k]; }
    else if (naoLidos[k]) out[k + 'Enc'] = naoLidos[k]; // não apaga o que não consegui ler
    delete out[k];
  }
  const txt = JSON.stringify(out, null, 2);
  const tmp = configFile + '.tmp';
  fs.writeFileSync(tmp, txt);
  fs.renameSync(tmp, configFile);
  try { fs.writeFileSync(configFile + '.bak', txt); } catch {}
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }
const janelaVisivel = () => !!(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
// While the window is hidden in the tray nothing is shown, so state pushes are skipped; the
// latest state is pushed again when the window comes back.
function sendEstado(s) { if (janelaVisivel()) send('estado', s); }
function atualizarPlano() {
  if (!engine) return;
  const oculto = !janelaVisivel();
  engine.setSegundoPlano(oculto);
  if (!oculto) send('estado', engine.state());
}
function mostrarJanela() { if (!win || win.isDestroyed()) return; win.show(); if (win.isMinimized()) win.restore(); win.focus(); }

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161616' : '#ffffff',
    title: 'TeleDrive',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.TELEDISCO_SHOT && !app.isPackaged) { // dev only: save a screenshot and exit
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      if (process.env.TELEDISCO_SHOT_TAB) {
        await win.webContents.executeJavaScript(
          `(() => { const b = document.querySelector('.nav[data-tela="${process.env.TELEDISCO_SHOT_TAB}"]'); if (b) b.click(); })()`
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, 700));
      }
      fs.writeFileSync(process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  for (const ev of ['show', 'hide', 'minimize', 'restore']) win.on(ev, atualizarPlano);
  // Windows is logging off / shutting down: do not block it with the tray-hide or quit dialog.
  win.on('session-end', () => { quitting = true; finalizarRapido(); });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (isWindows && !config.trayHintShown && tray) {
      tray.displayBalloon({ title: 'TeleDrive', content: 'Still running here in the tray. The drive stays mounted.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

// The notification-area icon lives in explorer.exe. Rebuilding its menu/tooltip on every state
// push (up to 10x a second during transfers) loaded Explorer itself; only touch it on change.
let trayChave = null;
function updateTray(state) {
  if (!tray) return;
  const m = state && state.mounted;
  const pausado = !!(state && state.transferencias && state.transferencias.todas);
  const chave = JSON.stringify([m ? m.letter : null, state && state.status, pausado]);
  if (chave === trayChave) return;
  trayChave = chave;
  tray.setToolTip(m ? `TeleDrive — ${mountPath(m.letter)} mounted${pausado ? ' (transfers paused)' : ''}` : 'TeleDrive');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open TeleDrive', click: () => mostrarJanela() },
    m ? { label: 'Open drive', click: () => shell.openPath(mountPath(m.letter)) } : { label: 'Mount drive', enabled: state && state.status === 'conectado', click: () => doMount() },
    m ? { label: 'Unmount', click: () => engine.unmount() } : { type: 'separator' },
    ...(m || pausado ? [pausado ? { label: 'Resume transfers', click: () => engine.continuarTudo() } : { label: 'Pause transfers', click: () => engine.pausarTudo() }] : []),
    { type: 'separator' },
    { label: 'Quit', click: () => quitApp() },
  ]));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp() {
  if (!isWindows) return Promise.resolve(false);
  if (winfspInstalled({ fresh: true })) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  engine.log('Installing WinFsp (drive component). Confirm the Windows prompt...');
  instalandoWinfsp = new Promise((resolve) => {
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  }).then((code) => {
    const ok = winfspInstalled({ fresh: true });
    engine.log(ok ? 'WinFsp installed: the drive has no size limit.' : `WinFsp was not installed (code ${code}). The drive will run in limited mode.`);
    instalandoWinfsp = null;
    engine._emit();
    return ok;
  });
  return instalandoWinfsp;
}

async function doMount(letter) {
  if (engine.mounter.letter) return engine.state();
  // primeira montagem sem WinFsp: instala sozinho (uma vez; depois só pelo botão)
  if (isWindows && !winfspInstalled() && !config.winfspPerguntado) {
    config.winfspPerguntado = true; saveConfig(config);
    await instalarWinfsp();
  }
  try { return await engine.mount(letter); }
  catch (e) { engine.log('Error mounting:', e.message); throw e; }
}

// Upper bound for the whole quit sequence. Past it the app exits anyway (rclone is force-killed
// first), so a hung network call can never leave an unkillable TeleDrive behind.
const PRAZO_SAIDA_MS = 20000;
let perguntandoSaida = null;
let saindo = null;

/** Last resort, synchronous: kill rclone and exit now. */
function finalizarRapido(code = 0) {
  quitting = true;
  try { if (engine) engine.mounter.killSync(); } catch {}
  registrarFlushSync();
  app.exit(code);
}

async function quitApp(beforeExit) {
  if (saindo) return saindo;
  if (perguntandoSaida) { mostrarJanela(); return perguntandoSaida; }
  const busy = engine && engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy && beforeExit) throw new Error("Wait for active transfers to finish before installing.");
  if (busy) {
    // The window is usually hidden in the tray here. A message box parented to a hidden window
    // can be invisible yet still block, so show the window first.
    perguntandoSaida = (async () => {
      mostrarJanela();
      const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', buttons: ['Wait', 'Quit anyway'], defaultId: 0, cancelId: 0, title: 'Upload in progress', message: 'Files are being sent to Telegram right now. If you quit, those copies are interrupted and Windows will warn that they did not finish: just copy them again later.' });
      return r.response !== 0;
    })().finally(() => { perguntandoSaida = null; });
    if (!(await perguntandoSaida)) return;
  }
  quitting = true;
  saindo = (async () => {
    const forcar = setTimeout(() => { registrar('Quit: deadline reached, forcing exit.'); finalizarRapido(0); }, PRAZO_SAIDA_MS + 5000);
    try { if (engine) await engine.encerrar({ prazoMs: PRAZO_SAIDA_MS }); } catch {}
    clearTimeout(forcar);
    try { if (tray) { tray.destroy(); tray = null; } } catch {}
    registrarFlushSync();
    if (beforeExit) {
      try { await beforeExit(); }
      catch (error) {
        await dialog.showMessageBox(win, {
          type: 'error', title: 'Update could not be installed', message: error.message,
          detail: 'Reopen TeleDrive to retry. For permission or layout errors, install the verified download manually after quitting.',
          buttons: ['Close'],
        });
      }
    }
    app.quit();
  })();
  return saindo;
}

app.whenReady().then(async () => {
  if (isWindows) app.setAppUserModelId('com.dimzfrantic.tele2drive');
  const existing = fs.existsSync(configFile) || fs.existsSync(configFile + ".bak");
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => { sendEstado(s); updateTray(s); },
  });
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  engine.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => engine.refreshLetters()).catch(() => {}); };
  createWindow();
  win.webContents.once("did-finish-load", () => {
    void concluirAtualizacao(existing).catch((error) => registrar("Update startup: " + error.message));
  });
  engine.setSegundoPlano(!janelaVisivel());
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.on('click', () => mostrarJanela());
  updateTray(engine.state());
  // An rclone left over from a crash keeps the old drive letter mounted with a dead backend,
  // which makes Explorer hang on that drive. Clear it before anything else.
  await killStaleRclone(path.join(dataDir, 'rclone.pid'), { log: (l) => engine.log(l) }).catch(() => {});
  void limparConfigsRclone();
  engine.refreshLetters();

  // reconecta sozinho e monta se estava configurado
  try {
    await engine.resume();
  } catch (e) { engine.log('Did not reconnect:', e.message); }
  engine.refreshLetters();
});

app.on('second-instance', () => mostrarJanela());
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });
// Whatever path ends the process (crash in main, app.exit, signal), rclone must not outlive it:
// on Windows a child is not killed with its parent, and an orphaned mount freezes Explorer.
process.on('exit', () => { try { if (engine) engine.mounter.killSync(); } catch {} registrarFlushSync(); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => finalizarRapido(0));

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Error:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'Invalid phone number. Include the country code, e.g. +1 555 000 0000',
    PHONE_CODE_INVALID: 'Wrong code.',
    PHONE_CODE_EXPIRED: 'The code expired. Request another one.',
    PASSWORD_HASH_INVALID: 'Wrong two-step verification password.',
    API_ID_INVALID: 'This Telegram app key is not valid. Check the api_id and api_hash in Settings > Account & key.',
    FLOOD_WAIT: 'Too many attempts. Wait a few minutes.',
    PHONE_NUMBER_BANNED: 'This number is banned by Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(async () => ({ ...(await engine.state()), variante: VARIANTE || 'personal', versao: app.getVersion() })));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('montar', wrap((letter) => doMount(letter)));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('WinFsp was not installed. Try again and click "Yes" when Windows asks for permission.');
  // estava no modo limitado: remonta no modo completo
  if (engine.mounter.letter && engine.mounter.mode !== 'rclone') { const L = engine.mounter.letter; await engine.unmount(); await doMount(L); }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => { if (engine.mounter.letter) shell.openPath(mountPath(engine.mounter.letter)); }));
ipcMain.handle('pausarTransferencia', wrap((id) => engine.pausarTransferencia(id)));
ipcMain.handle('continuarTransferencia', wrap((id) => engine.continuarTransferencia(id)));
ipcMain.handle('cancelarTransferencia', wrap((id) => engine.cancelarTransferencia(id)));
ipcMain.handle('pausarTudo', wrap(() => engine.pausarTudo()));
ipcMain.handle('continuarTudo', wrap(() => engine.continuarTudo()));
ipcMain.handle('limparRecentes', wrap(() => engine.limparRecentes()));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('esquecerPasta', wrap((k) => engine.esquecerPasta(k)));
ipcMain.handle('sair', wrap(async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('validarChaveApi', wrap((id, hash) => validarChave(id, hash, engine._proxy())));
// Proxy (#10/#11). The stored secret/password never goes to the renderer: 'proxy' returns
// temSegredo instead, and an empty secret on save keeps the stored one (see Engine._validarProxy).
ipcMain.handle('proxy', wrap(() => engine._proxyInfo()));
ipcMain.handle('salvarProxy', wrap((cfg) => engine.setProxy(cfg)));
ipcMain.handle('testarProxy', wrap((cfg) => engine.testarProxy(cfg)));
// Only echoes back what the user pasted, to fill the form.
ipcMain.handle('lerLinkProxy', wrap((link) => parseProxyLink(link)));
// Saved connections. Like 'proxy' above, answers never contain a secret or a password.
ipcMain.handle('conexoes', wrap(() => engine.conexoes()));
ipcMain.handle('adicionarConexoes', wrap((entrada) => engine.adicionarConexoes(entrada)));
ipcMain.handle('removerConexao', wrap((id) => engine.removerConexao(id)));
ipcMain.handle('testarConexoes', wrap((ids) => engine.testarConexoes(ids)));
ipcMain.handle('usarConexao', wrap((id) => engine.usarConexao(id)));
ipcMain.handle('usoCache', wrap(() => engine.usoCache()));
ipcMain.handle('limparCaches', wrap(async (o) => {
  const pedido = { upload: !!(o && o.upload), previas: !!(o && o.previas), temporarios: !!(o && o.temporarios), atualizacoes: !!(o && o.atualizacoes) };
  // A running update check or download owns the updates folder: "Clear all" skips it.
  const atualizacaoEmUso = pedido.atualizacoes && !!updateTask;
  if (atualizacaoEmUso) {
    if (!pedido.upload && !pedido.previas && !pedido.temporarios) throw new Error('An update is being downloaded or installed. Try again when it finishes.');
    pedido.atualizacoes = false;
  }
  if (pedido.atualizacoes) readyUpdate = undefined;
  return { ...(await engine.limparCaches(pedido)), atualizacaoEmUso };
}));
ipcMain.handle('salvarChaveApi', wrap((id, hash) => engine.setApiKey(id, hash)));
ipcMain.handle('limparChaveApi', wrap(() => engine.clearApiKey()));
const LOGIN_ITEM = { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] };
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: process.platform !== 'linux' && app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
  platform: process.platform,
  cacheSizeGB: config.cacheSizeGB || 10,
  volumeLabel: config.volumeLabel || 'TeleDrive',
  modoEnvio: config.modoEnvio === 'cache' ? 'cache' : 'direto',
  cachePreviasMB: engine._limitePrevias(),
  pastaCache: engine._pastaCache(),
  pastaCachePadrao: !config.pastaCache,
  apagarAposEnvio: config.apagarAposEnvio !== false,
  portable: !!portableDir,
})));
ipcMain.handle('salvarOpcoes', wrap(async (o) => {
  const volumeLabel = 'volumeLabel' in o ? normalizeVolumeLabel(o.volumeLabel) : (config.volumeLabel || 'TeleDrive');
  const labelChanged = volumeLabel !== (config.volumeLabel || 'TeleDrive');
  config.volumeLabel = volumeLabel;
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  // 'miniaturas' (removed thumbnail pre-generator, #13) is ignored if an old renderer sends it.
  if ('autoStart' in o && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: !!o.autoStart, ...LOGIN_ITEM });
  saveConfig(config);
  const remontar = engine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache, apagarAposEnvio: o.apagarAposEnvio });
  if (remontar || (labelChanged && engine.mounter.mode === 'rclone' && process.platform !== 'linux')) {
    const ocupado = engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando');
    if (ocupado) return { remontar: 'depois' };
    const L = engine.mounter.letter;
    await engine.unmount();
    await doMount(L);
    return { remontar: 'feito' };
  }
  return true;
}));
ipcMain.handle('escolherPastaCache', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'TeleDrive cache folder', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (engine.mounter.letter && p.toUpperCase().startsWith(engine.mounter.letter + ':')) throw new Error('The cache cannot live inside the TeleDrive drive itself.');
  return path.join(p, 'Tele2Drive-cache');
}));
ipcMain.handle('cifraLigar', wrap((senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', wrap(() => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', wrap((senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', wrap((atual, nova) => engine.trocarSenhaCifra(atual, nova)));

const updateRoot = path.join(dataDir, 'updates');
const ciBuild = require('./package.json').ciBuild;
const isUpdateBuild = (value) => /^\d+\.\d+\.\d+(?:-ci\.\d+\.\d+)?$/.test(value);
let releaseCache;
let updateTask;
let readyUpdate;

ipcMain.handle('verificarAtualizacao', wrap(async (forcar) => {
  const atual = ciBuild || app.getVersion();
  if (!app.isPackaged || VARIANTE !== 'public') {
    if (forcar) throw new Error('In-app updates require an installed TeleDrive Public package.');
    return { disponivel: false, atual };
  }
  if (updateTask) {
    if (forcar) throw new Error('An update operation is already in progress.');
    return { disponivel: false, atual };
  }
  const task = async () => {
    if (forcar || atualizacao.precisaChecar(config.atualizacao)) {
      try {
        releaseCache = await atualizacao.buscarRelease();
        config.atualizacao = { checadoEm: Date.now(), tag: releaseCache.tag, url: releaseCache.url };
      } catch (error) {
        registrar(`Update check failed: ${error.message}`);
        config.atualizacao = { ...config.atualizacao, checadoEm: Date.now() };
        if (forcar) throw error;
      } finally {
        saveConfig(config);
      }
    }
    const nova = atualizacao.avaliar({ atual, cache: config.atualizacao, ignorada: forcar ? null : config.atualizacaoIgnorada });
    if (!nova) return { disponivel: false, atual };
    if (!forcar) return { disponivel: true, atual, ...nova };
    readyUpdate = undefined;
    const asset = atualizacao.pacoteDaPlataforma(releaseCache, process.platform, process.arch);
    const dir = path.join(updateRoot, nova.versao);
    const file = path.join(dir, asset.name);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await atualizacao.verificarPacote(file, asset).catch(async () => {
      await fs.promises.rm(file, { force: true });
      await fs.promises.rm(file + '.part', { force: true });
      await atualizacao.baixarPacote(asset, file, (percent) => send('progressoAtualizacao', { ...nova, atual, percent }));
    });
    readyUpdate = { asset, dir, file, build: nova.versao };
    return { disponivel: true, atual, ...nova, pronto: true };
  };
  updateTask = task();
  try { return await updateTask; } finally { updateTask = undefined; }
}));

ipcMain.handle('ignorarAtualizacao', wrap(async (versao) => {
  if (updateTask) throw new Error('An update operation is already in progress.');
  if (!isUpdateBuild(versao)) throw new Error('Unknown version.');
  config.atualizacaoIgnorada = String(versao);
  readyUpdate = undefined;
  saveConfig(config);
  return true;
}));

ipcMain.handle('abrirAtualizacao', wrap(async () => {
  await shell.openExternal(`https://github.com/${atualizacao.REPO}/releases/latest`);
  return true;
}));

ipcMain.handle('instalarAtualizacao', wrap(async () => {
  if (updateTask || quitting || !readyUpdate) throw new Error('Check for updates and verify a package first.');
  updateTask = instalarAtualizacao(readyUpdate);
  try { return await updateTask; } finally { updateTask = undefined; }
}));

async function instalarAtualizacao({ asset, dir, file, build }) {
  await atualizacao.verificarPacote(file, asset);
  const appImage = process.env.APPIMAGE;
  if (process.platform === 'darwin') {
    const answer = await dialog.showMessageBox(win, {
      title: 'Install Update',
      message: 'Replace TeleDrive Public in Finder',
      detail: 'Wait for uploads to finish and choose Quit from the tray. Open the verified disk image, keep a copy of your existing app, then drag the new app into Applications (or your current installation folder). Use Finder to authorize the copy if required. Eject the disk image and launch the copied app. This build is unsigned and unnotarized, so Gatekeeper may block it.',
      buttons: ['Open Disk Image', 'Cancel'], cancelId: 1,
    });
    if (answer.response !== 0) return false;
    config.updatePending = { build };
    saveConfig(config);
    const error = await shell.openPath(file);
    if (error) throw new Error(`Could not open the disk image: ${error}. Package: ${file}`);
    return true;
  }

  if (isWindows) {
    const installed = path.dirname(process.execPath);
    const uninstaller = path.join(installed, 'Uninstall TeleDrive Public.exe');
    const inside = (parent, child) => {
      const relative = path.relative(parent, child);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
    };
    if (portableDir || inside(installed, dir) || inside(installed, engine._pastaCache())
      || inside(updateRoot, installed)
      || !fs.existsSync(uninstaller)) {
      shell.showItemInFolder(file);
      throw new Error('This Windows layout cannot be replaced in-app. The verified installer is selected in Explorer. Quit TeleDrive before running it manually.');
    }
    return quitApp(async () => {
      const backup = path.join(dir, 'previous');
      if (!fs.existsSync(backup)) {
        await atualizacao.guardarInstalacaoWindows(installed, backup);
      }
      config.updatePending = { build };
      saveConfig(config);
      const error = await shell.openPath(file);
      if (error) throw new Error(`Windows could not start Setup: ${error}. Recovery copy: ${backup}`);
    });
  }

  if (!appImage || !path.isAbsolute(appImage) || !appImage.toLowerCase().endsWith('.appimage')) {
    shell.showItemInFolder(file);
    throw new Error('This Linux layout cannot be replaced in-app. Quit TeleDrive and install the verified AppImage manually in a writable directory.');
  }
  return quitApp(async () => {
    const backup = appImage + '.previous-' + build;
    config.updatePending = { build, appImage };
    saveConfig(config);
    try {
      await atualizacao.substituirAppImage(file, appImage, backup, asset);
    } catch (error) {
      throw new Error(`Could not replace the AppImage: ${error.message}\nVerified package: ${file}`);
    }
    await dialog.showMessageBox(win, {
      title: 'Update ready',
      message: 'Open TeleDrive again from the same AppImage.',
      detail: `If the new build fails to open, restore the previous AppImage from ${backup}.`,
    });
  });
}

async function concluirAtualizacao(existing) {
  if (VARIANTE !== 'public' || !ciBuild || (process.platform === 'darwin' && /\/Volumes\/|\/AppTranslocation\//.test(app.getAppPath()))) return;
  void limparAtualizacao().then(oferecerLixeiraMac).catch((error) => registrar('Update cleanup: ' + error.message));
  await atualizacao.mostrarNotas(ciBuild, path.join(dataDir, 'last-build'), path.join(__dirname, 'RELEASE_NOTES.md'), existing,
    (detail) => dialog.showMessageBox(win, { title: 'What’s New', message: `What’s New in TeleDrive ${ciBuild}`, detail, buttons: ['Close'] }));
}

async function limparAtualizacao() {
  const pending = isUpdateBuild(config.updatePending?.build) ? config.updatePending : undefined;
  const incompleta = pending && atualizacao.comparar(ciBuild, pending.build) < 0;
  if (config.updatePending && !incompleta) {
    delete config.updatePending;
    saveConfig(config);
  }
  // Also covers builds installed by hand, which never set updatePending.
  const { removidos, falhas } = await atualizacao.limparAtualizacoes({
    root: updateRoot,
    atual: ciBuild,
    pendente: incompleta ? pending.build : undefined,
    appImages: [process.env.APPIMAGE, pending?.appImage].filter((file) => typeof file === 'string' && path.isAbsolute(file)),
  });
  if (removidos.length) registrar(`Update cleanup: removed ${removidos.length} old item(s).`);
  for (const falha of falhas) registrar('Update cleanup: ' + falha);
  if (incompleta) {
    const recovery = pending.appImage ? pending.appImage + '.previous-' + pending.build : path.join(updateRoot, pending.build);
    await dialog.showMessageBox(win, {
      title: 'Update incomplete',
      message: 'TeleDrive is still running the previous build.',
      detail: `Check for updates to retry. If replacement failed, look for the installer and recovery copy at ${recovery}.`,
    });
  }
}

// Finder keeps the app's old name beside the new one. Asks once; "Keep" is remembered.
async function oferecerLixeiraMac() {
  if (process.platform !== 'darwin' || config.manterAppAntigo) return;
  const antigo = await atualizacao.appAntigoMac(process.execPath);
  if (!antigo) return;
  const { response } = await dialog.showMessageBox(win, {
    title: 'Old copy found',
    message: 'Move the old “Tele2Drive Public” app to the Trash?',
    detail: `The app is now called TeleDrive Public. The old copy is still at ${antigo}. Your sign-in, settings and files are kept.`,
    buttons: ['Move to Trash', 'Keep'], defaultId: 0, cancelId: 1,
  });
  if (response === 0) {
    await shell.trashItem(antigo);
  } else {
    config.manterAppAntigo = true;
    saveConfig(config);
  }
}
