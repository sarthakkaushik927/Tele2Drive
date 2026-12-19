'use strict';
// Cache de carregamento ("prévias"): guarda em disco só o 1º trecho (1 MB) de cada arquivo e, em vídeos,
// o último (onde fica o índice do MP4). É o que o Windows lê para miniaturas, ícones, duração e
// propriedades — então abrir uma pasta fica rápido sem baixar os arquivos inteiros.
// Fica em dados\previas, sobrevive a reinícios e se limita sozinho (apaga os mais antigos).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const LIMITE_PADRAO = 1024 * 1024 * 1024; // 1 GB

class Previas {
  constructor(dir, limite) {
    this.dir = dir;
    this.limite = limite ?? LIMITE_PADRAO;
    this.total = 0;
    this.itens = new Map(); // nome -> {tam, uso}
    this._mutation = Promise.resolve();
    this.pronto = this._carregar();
  }

  async _carregar() {
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      for (const nome of await fsp.readdir(this.dir)) {
        if (!nome.endsWith('.bin')) { fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {}); continue; }
        try {
          const st = await fsp.stat(path.join(this.dir, nome));
          this.itens.set(nome, { tam: st.size, uso: st.mtimeMs });
          this.total += st.size;
        } catch {}
      }
      if (this.total > this.limite) await this._prune();
    } catch {}
  }

  _nome(chave, offset) { return crypto.createHash('sha1').update(chave + '@' + offset).digest('hex') + '.bin'; }
  tem(chave, offset) { return this.itens.has(this._nome(chave, offset)); }
  _mutate(action) {
    const next = this._mutation.then(action);
    this._mutation = next.catch(() => {});
    return next;
  }

  async ler(chave, offset) {
    await this.pronto;
    const nome = this._nome(chave, offset);
    const it = this.itens.get(nome);
    if (!it) return null;
    try {
      const buf = await fsp.readFile(path.join(this.dir, nome));
      it.uso = Date.now();
      return buf;
    } catch {
      if (this.itens.get(nome) === it) { this.itens.delete(nome); this.total -= it.tam; }
      return null;
    }
  }

  async gravar(chave, offset, buf) {
    await this.pronto;
    if (buf.length > this.limite || !this.limite) return;
    const nome = this._nome(chave, offset);
    return this._mutate(async () => {
    if (this.itens.has(nome)) return;
    const tmp = path.join(this.dir, nome + '.tmp');
    try {
      await fsp.writeFile(tmp, buf);
      await fsp.rename(tmp, path.join(this.dir, nome));
      this.itens.set(nome, { tam: buf.length, uso: Date.now() });
      this.total += buf.length;
      if (this.total > this.limite) await this._prune();
    } catch { fsp.rm(tmp, { force: true }).catch(() => {}); }
    });
  }

  async _enxugar() {
    await this.pronto;
    return this._mutate(() => this._prune());
  }

  async _prune() {
    const ordem = [...this.itens.entries()].sort((a, b) => a[1].uso - b[1].uso);
    for (const [nome, it] of ordem) {
      if (this.total <= this.limite * 0.85) break;
      this.itens.delete(nome);
      this.total -= it.tam;
      await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
    }
  }

  async limpar() {
    await this.pronto;
    return this._mutate(async () => {
    for (const nome of this.itens.keys()) await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
    this.itens.clear(); this.total = 0;
    });
  }

  info() { return { arquivos: this.itens.size, bytes: this.total, limite: this.limite }; }
}

module.exports = { Previas };
