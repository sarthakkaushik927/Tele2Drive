import React, { useEffect, useRef, useState } from 'react';
import type { ConexaoInfo, ConexoesAdicionadas, ProxyCfg, TipoProxy } from '../api';
import { aplicarConexoes, sairDaConexao } from '../actions';
import { chamar, iguaisJson, toast, useLoja } from '../store';
import { cx, useAcao } from '../util';

const DIRETA: ConexaoInfo = { id: 'direta', type: 'none', descricao: 'Direct connection', ativa: true, teste: null };
const SO_DIRETA = [DIRETA];

const nomeDe = (c: ConexaoInfo) => (c.type === 'none' ? 'Direct (no proxy)' : c.descricao);

/** The connection that answered fastest in the last test, or null. */
export function maisRapida(lista: ConexaoInfo[]): ConexaoInfo | null {
  const ok = lista.filter((c) => c.teste?.estado === 'ok');
  return ok.reduce<ConexaoInfo | null>((m, c) => (!m || (c.teste?.ms ?? Infinity) < (m.teste?.ms ?? Infinity) ? c : m), null);
}

function Resultado({ c }: { c: ConexaoInfo }) {
  const t = c.teste;
  if (!t) return <span className="tag">Not tested</span>;
  if (t.estado === 'testando') return <span className="tag">Testing…</span>;
  if (t.estado === 'ok') return <span className="tag con-ok">Works{t.ms !== undefined ? ` · ${Math.round(t.ms)} ms` : ''}</span>;
  return <span className="tag con-falha">Failed</span>;
}

function Linha({ c, rapida, escolha, aoEscolher }: { c: ConexaoInfo; rapida: boolean; escolha?: string; aoEscolher?: (id: string) => void }) {
  const [testando, testar] = useAcao();
  const [usando, usar] = useAcao();
  const [removendo, remover] = useAcao();
  const nome = nomeDe(c);
  const ocupada = testando || c.teste?.estado === 'testando';
  const aoTestar = () => testar(async () => aplicarConexoes(await chamar('testarConexoes', [[c.id]])));
  const aoUsar = () => usar(async () => {
    const r = await chamar('usarConexao', [c.id]);
    if (!r) return;
    toast(`Now using: ${nome}.${r !== true && r.reconectado ? ' Reconnected.' : ''}`);
    aplicarConexoes(await chamar('conexoes', []));
  });
  const aoRemover = () => remover(async () => {
    if (!confirm(`Remove "${nome}" from your saved connections?`)) return;
    aplicarConexoes(await chamar('removerConexao', [c.id]));
  });
  const titulo = <span className="t"><b>{nome}</b>{rapida && <span className="con-selo">Fastest</span>}{!aoEscolher && c.ativa && <span className="con-selo">In use</span>}</span>;
  return (
    <li className="con" data-conexao={c.id}>
      {aoEscolher
        ? <label className="con-nome"><input type="radio" name="conexao" value={c.id} checked={escolha === c.id} onChange={() => aoEscolher(c.id)} />{titulo}</label>
        : <div className="con-nome">{titulo}</div>}
      <Resultado c={c} />
      <span className="con-botoes">
        <button className="sec" data-acao="testar" aria-label={`Test ${nome}`} disabled={ocupada} onClick={aoTestar}>Test</button>
        {!aoEscolher && <button className="sec" data-acao="usar" aria-label={`Use ${nome}`} disabled={usando || c.ativa} onClick={aoUsar}>Use</button>}
        {c.type !== 'none' && <button className="sec" data-acao="remover" aria-label={`Remove ${nome}`} disabled={removendo || c.ativa} title={c.ativa ? 'Switch to another connection before removing this one' : undefined} onClick={aoRemover}>Remove</button>}
      </span>
      {c.teste?.estado === 'falhou' && c.teste.erro && <span className="con-erro">{c.teste.erro}</span>}
    </li>
  );
}

/**
 * Add proxies from links (one per line) or by hand. Links, passwords and secrets stay in
 * uncontrolled inputs, never in the store, and are cleared once the main process has them.
 */
function Adicionar() {
  const [tipo, setTipo] = useState<Exclude<TipoProxy, 'none'>>('socks5');
  const [erro, setErro] = useState<string | null>(null);
  const [ignoradas, setIgnoradas] = useState<ConexoesAdicionadas['ignoradas']>([]);
  const links = useRef<HTMLTextAreaElement>(null);
  const host = useRef<HTMLInputElement>(null);
  const porta = useRef<HTMLInputElement>(null);
  const usuario = useRef<HTMLInputElement>(null);
  const senha = useRef<HTMLInputElement>(null);
  const segredo = useRef<HTMLInputElement>(null);
  const [enviando, enviar] = useAcao();

  const mandar = async (entrada: string | ProxyCfg, limpar: () => void) => {
    setErro(null); setIgnoradas([]);
    const r = await chamar('adicionarConexoes', [entrada], setErro);
    if (!r || r === true) return;
    const n = r.adicionadas || 0;
    const fora = r.ignoradas || [];
    setIgnoradas(fora);
    aplicarConexoes(r);
    if (n) toast(`${n} connection${n === 1 ? '' : 's'} added. Test ${n === 1 ? 'it' : 'them'} before choosing.`);
    if (n || !fora.length) limpar();
  };
  const aoColar = () => enviar(async () => {
    const texto = (links.current?.value ?? '').trim();
    if (!texto) { toast('Paste at least one tg://proxy, tg://socks or t.me/proxy link.', true); return; }
    await mandar(texto, () => { if (links.current) links.current.value = ''; });
  });
  const aoManual = () => enviar(async () => {
    const p = (porta.current?.value ?? '').trim();
    const c: ProxyCfg = { type: tipo, host: (host.current?.value ?? '').trim(), port: /^\d+$/.test(p) ? Number(p) : p };
    if (tipo === 'socks5') { const u = (usuario.current?.value ?? '').trim(); if (u) c.username = u; c.password = senha.current?.value ?? ''; }
    else c.secret = (segredo.current?.value ?? '').trim();
    await mandar(c, () => { for (const r of [host, porta, usuario, senha, segredo]) if (r.current) r.current.value = ''; });
  });

  return (
    <div className="con-novo">
      <label>Add proxies from links, one per line
        <textarea id="proxyLink" ref={links} rows={3} placeholder={'tg://proxy?server=…\nhttps://t.me/socks?server=…'} autoComplete="off" spellCheck={false} />
      </label>
      <div className="acoes"><button className="sec" id="btProxyLink" disabled={enviando} onClick={aoColar}>Add links</button></div>
      <details id="proxyManual">
        <summary>Enter a proxy by hand</summary>
        <div className="con-manual">
          <div className="linha">
            <label>Type<select id="proxyTipo" value={tipo} onChange={(e) => setTipo(e.target.value === 'mtproto' ? 'mtproto' : 'socks5')}>
              <option value="socks5">SOCKS5</option><option value="mtproto">MTProto</option>
            </select></label>
            <label className="largo">Server<input id="proxyHost" ref={host} placeholder="proxy.example.com" autoComplete="off" spellCheck={false} /></label>
            <label>Port<input id="proxyPorta" ref={porta} inputMode="numeric" placeholder="1080" autoComplete="off" /></label>
          </div>
          <div className={cx('linha', tipo !== 'socks5' && 'oculto')} id="proxySocks">
            <label>Username (optional)<input id="proxyUsuario" ref={usuario} autoComplete="off" spellCheck={false} /></label>
            <label>Password (optional)<input id="proxySenha" ref={senha} type="password" autoComplete="off" /></label>
          </div>
          <div className={cx(tipo !== 'mtproto' && 'oculto')} id="proxyMtproto">
            <label>Secret<input id="proxySegredo" ref={segredo} type="password" autoComplete="off" spellCheck={false} placeholder="hex or base64 secret" /></label>
            <p className="dica">FakeTLS secrets (starting with <b>ee</b>) are not supported yet: use a plain or <b>dd</b> secret, or a SOCKS5 proxy.</p>
          </div>
          <div className="acoes"><button className="sec" id="btSalvarProxy" disabled={enviando} onClick={aoManual}>Add proxy</button></div>
        </div>
      </details>
      <p className={cx('erro-inline', erro === null && 'oculto')} id="proxyErro" role="alert">{erro}</p>
      {ignoradas.length > 0 && (
        <div className="erro-inline" id="proxyIgnoradas" role="alert">
          <b>{ignoradas.length} line{ignoradas.length === 1 ? ' was' : 's were'} not added</b>
          <ul>{ignoradas.map((x, i) => <li key={i}>{x.linha ? `${x.linha}: ` : ''}{x.erro}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

/**
 * Saved connections with their test results. Mounted only while shown, so the ids exist once.
 * `escolha`/`aoEscolher` turn it into the login step: rows are picked there and applied by the
 * step's Continue button (`children`, right below the list). Without them (Settings) every row switches right away.
 */
export function Conexoes({ escolha, aoEscolher, children }: { escolha?: string; aoEscolher?: (id: string) => void; children?: React.ReactNode }) {
  const lista = useLoja((l) => l.estado?.conexoes?.lista ?? SO_DIRETA, iguaisJson);
  const [testando, testar] = useAcao();
  const [usando, usar] = useAcao();
  useEffect(() => { void chamar('conexoes', []).then(aplicarConexoes); }, []);

  const emTeste = testando || lista.some((c) => c.teste?.estado === 'testando');
  const rapida = maisRapida(lista);
  const testados = lista.filter((c) => c.teste?.estado === 'ok' || c.teste?.estado === 'falhou').length;
  const aoTestarTodas = () => testar(async () => aplicarConexoes(await chamar('testarConexoes', [])));
  const aoUsarRapida = () => usar(async () => {
    if (!rapida) return;
    if (aoEscolher) { aoEscolher(rapida.id); return; }
    const r = await chamar('usarConexao', [rapida.id]);
    if (!r) return;
    toast(`Now using: ${nomeDe(rapida)}.${r !== true && r.reconectado ? ' Reconnected.' : ''}`);
    aplicarConexoes(await chamar('conexoes', []));
  });

  return (
    <div className="conexoes" id="formProxy">
      <div className="acoes con-topo">
        <button className="sec" id="btTestarProxy" disabled={emTeste} onClick={aoTestarTodas}>{emTeste ? 'Testing…' : 'Test all'}</button>
        <button className="sec" id="btMaisRapida" disabled={!rapida || emTeste || usando || (!aoEscolher && rapida.ativa)} onClick={aoUsarRapida}>Use fastest</button>
        <span className="dica" role="status" id="conexoesStatus">{emTeste ? `Tested ${testados} of ${lista.length}` : rapida ? `Fastest: ${nomeDe(rapida)}` : testados ? 'No connection answered. Add another proxy and test again.' : ''}</span>
      </div>
      <ul className="con-lista" id="listaConexoes" aria-label="Connections">
        {lista.map((c) => <Linha key={c.id} c={c} rapida={c.id === rapida?.id} escolha={escolha} aoEscolher={aoEscolher} />)}
      </ul>
      {children}
      <Adicionar />
    </div>
  );
}

/** Settings section. */
export function CartaoConexao({ visivel }: { visivel: boolean }) {
  return (
    <div className="cartao" id="cartaoProxy">
      <p className="dica">Use a SOCKS5 or MTProto proxy if Telegram is blocked or slow on your network. Switching reconnects TeleDrive, so wait for uploads to finish first.</p>
      {visivel && <Conexoes />}
    </div>
  );
}

/** Login step: pick and test a connection before anything is sent to Telegram. */
export function PassoConexao({ podeVoltar }: { podeVoltar: boolean }) {
  const ativa = useLoja((l) => l.estado?.conexoes?.ativa ?? 'direta');
  const ids = useLoja((l) => (l.estado?.conexoes?.lista ?? SO_DIRETA).map((c) => c.id), iguaisJson);
  const [marcada, setMarcada] = useState<string | null>(null);
  const escolha = marcada !== null && ids.includes(marcada) ? marcada : ativa;
  const [indo, ir] = useAcao();
  const passo = useRef<HTMLDivElement>(null);
  // Opened with the "Change" button, which is gone now: keep the keyboard focus on the step.
  useEffect(() => { if (podeVoltar) passo.current?.querySelector<HTMLInputElement>('input[name=conexao]:checked')?.focus(); }, [podeVoltar]);
  const continuar = () => ir(async () => {
    const r = await chamar('usarConexao', [escolha]);
    if (r) await sairDaConexao();
  });
  return (
    <div className="cartao" id="passoConexao" ref={passo}>
      <Conexoes escolha={escolha} aoEscolher={setMarcada}>
        <div className="acoes con-fim">
          <button className="prim" id="btContinuarConexao" disabled={indo} onClick={continuar}>{indo ? 'Connecting…' : 'Continue to sign-in'}</button>
          {podeVoltar && <button className="sec" id="btVoltarConexao" disabled={indo} onClick={() => void sairDaConexao()}>Cancel</button>}
        </div>
      </Conexoes>
    </div>
  );
}
