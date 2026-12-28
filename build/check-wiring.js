// Static wiring check: every element id the UI probes (and the renderer) look up must exist in
// the React markup, the typed preload declaration must cover every preload channel, and the
// engine must expose the app-key helpers used by the IPC handlers.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const rd = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const rendererDir = path.join(root, 'renderer');
const fontes = [
  ...fs.readdirSync(rendererDir).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join('renderer', f)),
  ...fs.readdirSync(path.join(rendererDir, 'components')).filter((f) => f.endsWith('.tsx')).map((f) => path.join('renderer', 'components', f)),
];
const codigo = fontes.map((f) => rd(f)).join('\n');
const html = [rd('renderer', 'index.html'), ...fontes.filter((f) => f.endsWith('.tsx')).map((f) => rd(f))].join('\n');
const js = codigo;
const engine = rd('src', 'engine.js');
const main = rd('main.js');
const preload = rd('preload.js');
const stub = rd('build', 'stub-preload.js');
const apiTs = rd('renderer', 'api.ts');
const entry = rd('renderer', 'entry.tsx');
const probes = fs.readdirSync(path.join(root, 'build')).filter((f) => /^verify-.*\.js$/.test(f)).map((f) => rd('build', f)).join('\n');

const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const used = new Set([
  ...[...codigo.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]),
  ...[...probes.matchAll(/\b(?:el|vis|digitar|marcar)\('([^']+)'/g)].map((m) => m[1]),
]);
const missing = [...used].filter((id) => !htmlIds.has(id));
const canaisPreload = [...preload.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
const semTipo = canaisPreload.filter((c) => !new RegExp(`\\b${c}:`).test(apiTs));

console.log('renderer sources   :', fontes.length);
console.log('ids in markup      :', htmlIds.size);
console.log('ids looked up      :', used.size);
console.log('missing in markup  :', missing.length ? missing.join(', ') : '(none)');
console.log('preload channels   :', canaisPreload.length, semTipo.length ? `(untyped: ${semTipo.join(', ')})` : '(all typed in renderer/api.ts)');

// Connection manager, cache tools and transfer controls: each channel needs a handler, a bridge, a stub and an engine method.
const canaisConexaoECache = ['conexoes', 'adicionarConexoes', 'removerConexao', 'testarConexoes', 'usarConexao', 'usoCache', 'limparCaches',
  'pausarTransferencia', 'continuarTransferencia', 'cancelarTransferencia', 'pausarTudo', 'continuarTudo', 'limparRecentes'];

const checks = {
  'engine.apiKeySource': /apiKeySource\(\)\s*\{/.test(engine),
  'engine.setApiKey': /async setApiKey\(/.test(engine),
  'engine.clearApiKey': /async clearApiKey\(/.test(engine),
  'state exposes apiKey': /apiKey:\s*this\.apiKeySource\(\)/.test(engine),
  'ipc salvarChaveApi': /ipcMain\.handle\('salvarChaveApi'/.test(main),
  'ipc limparChaveApi': /ipcMain\.handle\('limparChaveApi'/.test(main),
  'preload exposes key fns': /salvarChaveApi:/.test(preload) && /limparChaveApi:/.test(preload),
  'ipc verificarAtualizacao': /ipcMain\.handle\('verificarAtualizacao'/.test(main),
  'preload exposes update fns': ['verificarAtualizacao:', 'ignorarAtualizacao:', 'abrirAtualizacao:', 'instalarAtualizacao:', 'aoProgressoAtualizacao:']
    .every((k) => preload.includes(k)),
  'stub-preload knows update fns': ['verificarAtualizacao', 'ignorarAtualizacao', 'abrirAtualizacao']
    .every((k) => stub.includes(k)),
  'connection, cache and transfer channels wired': canaisConexaoECache.every((k) => main.includes(`ipcMain.handle('${k}'`)
    && new RegExp(`^\\s+${k}:`, 'm').test(preload) && stub.includes(`'${k}'`)),
  'engine implements connection, cache and transfer channels': canaisConexaoECache.every((k) => new RegExp(`^\\s+(?:async )?${k}\\(`, 'm').test(engine)),
  'update link restricted': /shell\.openExternal\(`https:\/\/github\.com\/\$\{atualizacao\.REPO\}\/releases\/latest`\)/.test(main),
  'no youtube link': !/youtube|YT_URL|abrirLink/i.test(main + js + html),
  'imperative controller removed': !fs.existsSync(path.join(rendererDir, 'controller.js')),
  'entry exports probe helpers': /export \{ render, salvarChave, checarAtualizacao \}/.test(entry),
  'renderer reaches main only via window.api': !/require\(|ipcRenderer|nodeIntegration/.test(codigo),
  'preload channels typed': semTipo.length === 0 && canaisPreload.length > 30,
  'state pushes coalesced and paused when hidden': /requestAnimationFrame/.test(codigo) && /document\.hidden/.test(codigo) && /visibilitychange/.test(codigo),
  'footer credit': /TeleDrive by sarthakkaushik927/.test(html),
};
let bad = 0;
for (const [k, v] of Object.entries(checks)) { console.log((v ? 'ok   ' : 'FAIL ') + k); if (!v) bad++; }
process.exit(missing.length || bad ? 1 : 0);
