'use strict';
// Pré-carregador de ícones e miniaturas.
// O que deixa a pasta lenta não é a lista de arquivos (essa é instantânea): é o Windows abrindo cada
// arquivo para desenhar a miniatura (fotos, vídeos, PDF, Office) ou tirar o ícone de dentro do .exe.
// Aqui um processo separado, em prioridade baixa, pede ao próprio Windows para gerar essas miniaturas
// e ícones de toda a unidade, um arquivo por vez. Ele guarda no cache dele (thumbcache/iconcache), que
// sobrevive a reinícios — então, ao abrir a pasta, os ícones já aparecem prontos.
// IMPORTANTE: roda em outro processo (powershell) porque este processo serve a unidade.
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { killTree } = require('./mount');

const EXT = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wma|pdf|docx|xlsx|pptx|exe|epub|psd|svg)$/i;
const LOTE = 8;
const SEM_RESPOSTA = 30000;
const INTERVALO = 30000;
const MAX_FEITOS = 20000;
const ESPERA_FIM = 15000; // after a kill, stop waiting for 'close' (a worker stuck in drive I/O)
const VALIDADE = 30 * 24 * 3600 * 1000; // refaz depois de 30 dias (o Windows pode ter limpado o cache dele)

// Só ASCII (o PowerShell 5.1 lê .ps1 sem BOM como ANSI).
const SCRIPT = String.raw`param([string]$Lista)
$ErrorActionPreference = 'Continue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class XtdMini {
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
  static int Um(IShellItemImageFactory f, int tam, int flags) {
    IntPtr h; SIZE s = new SIZE(); s.cx = tam; s.cy = tam;
    int hr = f.GetImage(s, flags, out h);
    if (hr == 0 && h != IntPtr.Zero) DeleteObject(h);
    return hr;
  }
  public static int Gerar(string p) {
    object o = null;
    try {
      SHCreateItemFromParsingName(p, IntPtr.Zero, new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), out o);
      IShellItemImageFactory f = (IShellItemImageFactory)o;
      if (Um(f, 256, 0x18) == 0 && Um(f, 96, 0x18) == 0) return 1;
      int hr = Um(f, 256, 0);
      Um(f, 96, 0);
      Um(f, 32, 0);
      return hr == 0 ? 2 : hr;
    } catch (Exception e) { return Marshal.GetHRForException(e); }
    finally { if (o != null) Marshal.ReleaseComObject(o); }
  }
}
"@
$arqs = [IO.File]::ReadAllLines($Lista, [Text.Encoding]::UTF8)
for ($i = 0; $i -lt $arqs.Length; $i++) {
  [Console]::Out.WriteLine("A $i")
  [Console]::Out.Flush()
  $r = [XtdMini]::Gerar($arqs[$i])
  [Console]::Out.WriteLine("R $i $r")
  [Console]::Out.Flush()
}
[Console]::Out.WriteLine("FIM")
`;

const chave = (n) => `${n.path}|${n.mtime}|${n.size}`;

class Miniaturas {
  /**
   * @param {object} o
   * @param {string} o.dir     pasta de dados
   * @param {object} o.index   IndexStore
   * @param {()=>string|null} o.letra  letra montada (null = parar)
   */
  constructor({ dir, index, letra, log, onChange, powershell }) {
    this.dir = dir;
    this.index = index;
    this.letra = letra;
    this.log = log || (() => {});
    this.onChange = onChange || (() => {});
    this.ps = powershell || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.arqFeitos = path.join(dir, 'miniaturas.json');
    this.feitos = new Map();
    try { for (const [k, t] of Object.entries(JSON.parse(fs.readFileSync(this.arqFeitos, 'utf8')))) if (Date.now() - t < VALIDADE) this.feitos.set(k, t); } catch {}
    this.prioridade = [];
    this.ativo = false;
    this.proc = null;
    this._cycling = false;
    this._generation = 0;
    this.atual = null;
    this._info = { feitos: 0, total: 0 };
  }

  iniciar(atraso = 45000) {
    if (this.ativo) return;
    this.ativo = true;
    this._agendar(atraso);
  }

  parar() {
    this.ativo = false;
    this._generation++;
    clearTimeout(this._t1);
    this._t1 = null;
    this.prioridade = [];
    this._matar();
    // Stopping is rare (unmount/quit/toggle) and must persist before a restart reads the file.
    while (this.feitos.size > MAX_FEITOS) this.feitos.delete(this.feitos.keys().next().value);
    if (this._mudou || this._gravando) { this._mudou = false; try { fs.writeFileSync(this.arqFeitos, JSON.stringify(Object.fromEntries(this.feitos))); } catch {} }
    this.onChange();
  }

  _matar() {
    const p = this.proc;
    // Keep ownership until the child actually closes. A blocked shell extension
    // must not result in multiple PowerShell workers competing for the drive.
    if (p && p.pid) {
      try { p.kill(); } catch {}
      // Shell thumbnail handlers can start helper processes (e.g. dllhost); take the tree down.
      if (process.platform === 'win32') killTree(p.pid).catch(() => {});
    }
  }

  _agendar(atraso = INTERVALO) {
    if (!this.ativo || this._cycling || this._t1) return;
    this._t1 = setTimeout(() => {
      this._t1 = null;
      this._ciclo().catch((e) => this.log('Thumbnails:', e.message));
    }, atraso);
  }

  /** Pasta aberta agora: os arquivos dela passam na frente. */
  priorizar(arquivos) {
    if (!this.ativo) return;
    const novos = arquivos.filter((n) => n.type === 'file' && EXT.test(n.path) && !this.feitos.has(chave(n))).map((n) => n.path);
    if (!novos.length) return;
    const ja = new Set(novos);
    this.prioridade = novos.concat(this.prioridade.filter((p) => !ja.has(p))).slice(0, 500);
    this._agendar();
  }

  _candidatos() {
    const agora = Date.now();
    for (const [k, t] of this.feitos) if (agora - t >= VALIDADE) { this.feitos.delete(k); this._mudou = true; }
    const lote = [];
    while (this.prioridade.length && lote.length < LOTE) {
      const n = this.index.get(this.prioridade.shift());
      if (n && n.type === 'file' && n.size > 0 && EXT.test(n.path) && !this.feitos.has(chave(n))) lote.push(n);
    }
    this._info = { feitos: this.feitos.size, total: this.feitos.size + lote.length + this.prioridade.length };
    return lote;
  }

  async _ciclo() {
    if (!this.ativo || this._cycling) return;
    const L = this.letra();
    if (!L) return;
    const generation = this._generation;
    this._cycling = true;
    try {
    const lote = this._candidatos();
    this.onChange();
    if (!lote.length) return;
    const lista = path.join(this.dir, 'miniaturas-lista.txt');
    const script = path.join(this.dir, 'miniaturas.ps1');
    try {
      await fsp.writeFile(script, SCRIPT, 'ascii');
      await fsp.writeFile(lista, lote.map((n) => `${L}:` + n.path.replace(/\//g, '\\')).join('\r\n'), 'utf8');
    } catch (e) { this.log('Thumbnails: could not prepare:', e.message); return; }

    if (!this.ativo || generation !== this._generation || this.letra() !== L) return;
    const proc = spawn(this.ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Lista', lista], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = proc;
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    let buf = '', ultimo = Date.now(), atual = -1;
    const marcar = (i) => { const n = lote[i]; if (n) { this.feitos.set(chave(n), Date.now()); this._mudou = true; this._info.feitos++; } };
    proc.stdout.on('data', (d) => {
      ultimo = Date.now();
      buf += d.toString();
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const linha = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
        let m;
        if ((m = /^A (\d+)/.exec(linha))) { atual = Number(m[1]); this.atual = lote[atual] && lote[atual].path; }
        else if ((m = /^R (\d+)/.exec(linha))) { marcar(Number(m[1])); this.onChange(); }
      }
    });
    const vigia = setInterval(() => {
      if (Date.now() - ultimo <= SEM_RESPOSTA) return;
      clearInterval(vigia);
      const i = Math.max(atual, 0);
      this.log('Thumbnails: file took too long, skipping:', (lote[i] && lote[i].path) || '?');
      marcar(i);
      this._matar();
    }, 5000);
    proc.on('error', (e) => this.log('Thumbnails:', e.message));
    // A killed worker blocked inside drive I/O may never emit 'close'; do not let that wedge the
    // cycle (and keep a stuck process "owned") forever.
    await new Promise((r) => {
      let t = null;
      const fim = () => { clearTimeout(t); clearInterval(checar); r(); };
      proc.once('close', fim);
      const checar = setInterval(() => {
        if (t || (this.ativo && generation === this._generation && this.letra() === L)) return;
        t = setTimeout(fim, ESPERA_FIM);
      }, 1000);
    });
    clearInterval(vigia);
    if (this.proc === proc) this.proc = null;
    this.atual = null;
    this._salvar();
    this.onChange();
    } finally {
      this._cycling = false;
      if (this.prioridade.length && this.letra()) this._agendar();
    }
  }

  /**
   * Persists the done-list. Async and coalesced: the file holds up to MAX_FEITOS entries and used to
   * be written synchronously on the main process (which also serves the drive) after every batch.
   */
  _salvar() {
    while (this.feitos.size > MAX_FEITOS) this.feitos.delete(this.feitos.keys().next().value);
    if (this._gravando) { this._regravar = true; return this._gravando; }
    if (!this._mudou) return Promise.resolve();
    this._mudou = false;
    const txt = JSON.stringify(Object.fromEntries(this.feitos));
    const tmp = this.arqFeitos + '.tmp';
    this._gravando = fsp.writeFile(tmp, txt).then(() => fsp.rename(tmp, this.arqFeitos)).catch(() => {}).finally(() => {
      this._gravando = null;
      if (this._regravar) { this._regravar = false; this._salvar(); }
    });
    return this._gravando;
  }

  info() { return { ativo: this.ativo, rodando: !!this.proc, feitos: this._info.feitos, total: this._info.total, atual: this.atual }; }
}

module.exports = { Miniaturas, EXT_MINIATURA: EXT };
