import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ProxyCfg, type TipoProxy } from '../api';
import { chamar, ler as lerLoja, toast, useLoja } from '../store';
import { cx, useAcao } from '../util';

/** Safe text for the current connection, from the engine state. */
const descrever = (p: unknown): string => {
  if (typeof p === 'string') return p;
  if (p && typeof p === 'object' && typeof (p as { descricao?: unknown }).descricao === 'string') return (p as { descricao: string }).descricao;
  return '';
};

/**
 * Proxy settings (SOCKS5 or MTProto) for networks where Telegram is blocked. Mounted only while
 * shown, so the same ids are used on the login screen and in Options (never both at once).
 * The password and secret live only in uncontrolled password inputs: never in the store.
 */
export function FormProxy() {
  const atual = useLoja((l) => descrever(l.estado?.proxy));
  const [tipo, setTipo] = useState<TipoProxy>('none');
  const [host, setHost] = useState('');
  const [porta, setPorta] = useState('');
  const [usuario, setUsuario] = useState('');
  const [temSegredo, setTemSegredo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const senha = useRef<HTMLInputElement>(null);
  const segredo = useRef<HTMLInputElement>(null);
  const link = useRef<HTMLInputElement>(null);
  const limparSegredos = () => { for (const r of [senha, segredo, link]) if (r.current) r.current.value = ''; };

  const carregar = useCallback(async () => {
    const p = await chamar('proxy', []);
    if (!p || p === true) return;
    setTipo(p.type === 'socks5' || p.type === 'mtproto' ? p.type : 'none');
    setHost(p.host ? String(p.host) : '');
    setPorta(p.port ? String(p.port) : '');
    setUsuario(p.username || '');
    setTemSegredo(!!p.temSegredo);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  const cfg = (): ProxyCfg => {
    if (tipo === 'none') return { type: 'none' };
    const c: ProxyCfg = { type: tipo, host: host.trim(), port: /^\d+$/.test(porta.trim()) ? Number(porta.trim()) : porta.trim() };
    if (tipo === 'socks5') { if (usuario.trim()) c.username = usuario.trim(); c.password = senha.current?.value ?? ''; }
    else c.secret = (segredo.current?.value ?? '').trim();
    return c;
  };

  const [lendo, ler] = useAcao();
  const aoColar = () => ler(async () => {
    setErro(null);
    const texto = (link.current?.value ?? '').trim();
    if (!texto) { toast('Paste a tg://proxy, tg://socks or t.me/proxy link first.', true); return; }
    const c = await chamar('lerLinkProxy', [texto], setErro);
    if (!c || c === true) return;
    setTipo(c.type);
    setHost(c.host ? String(c.host) : '');
    setPorta(c.port ? String(c.port) : '');
    setUsuario(c.username || '');
    if (senha.current) senha.current.value = c.password || '';
    if (segredo.current) segredo.current.value = c.secret || '';
    if (link.current) link.current.value = '';
    toast('Proxy link read. Test it, then click Save.');
  });
  const [testando, testar] = useAcao();
  const aoTestar = () => testar(async () => {
    setErro(null);
    if (await chamar('testarProxy', [cfg()], setErro)) toast(tipo === 'none' ? 'Direct connection works: Telegram answered.' : 'The proxy works: Telegram answered through it.');
  });
  const [salvando, salvar] = useAcao();
  const aoSalvar = () => salvar(async () => {
    setErro(null);
    const r = await chamar('salvarProxy', [cfg()], setErro);
    if (!r) return;
    limparSegredos();
    const d = r !== true && r.proxy ? r.proxy : '';
    toast(`Connection settings saved${d ? `: ${d}` : ''}.${r !== true && r.reconectado ? ' Reconnected.' : ''}`);
    // A QR login already waiting was started on the old connection: restart it through the new one.
    if (lerLoja().estado?.status === 'aguardando-qr') void api.qrIniciar();
    await carregar();
  });

  const guardado = temSegredo ? 'Saved: leave empty to keep it' : '';
  return (
    <div id="formProxy">
      <p className="dica" id="proxyAtual">{atual ? `Now: ${atual}` : ''}</p>
      <div className="linha">
        <input id="proxyLink" ref={link} type="password" placeholder="Paste a tg://proxy or t.me/socks link" autoComplete="off" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Enter') void aoColar(); }} />
        <button className="sec" id="btProxyLink" disabled={lendo} onClick={aoColar}>Use link</button>
      </div>
      <div className="linha">
        <label>Type<select id="proxyTipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoProxy)}>
          <option value="none">None (direct)</option><option value="socks5">SOCKS5</option><option value="mtproto">MTProto</option>
        </select></label>
        <label className={cx(tipo === 'none' && 'oculto')}>Server<input id="proxyHost" value={host} placeholder="proxy.example.com" autoComplete="off" spellCheck={false} onChange={(e) => setHost(e.target.value)} /></label>
        <label className={cx(tipo === 'none' && 'oculto')}>Port<input id="proxyPorta" value={porta} inputMode="numeric" placeholder="1080" autoComplete="off" onChange={(e) => setPorta(e.target.value)} /></label>
      </div>
      <div className={cx('linha', tipo !== 'socks5' && 'oculto')} id="proxySocks">
        <label>Username (optional)<input id="proxyUsuario" value={usuario} autoComplete="off" spellCheck={false} onChange={(e) => setUsuario(e.target.value)} /></label>
        <label>Password<input id="proxySenha" ref={senha} type="password" autoComplete="off" placeholder={guardado} /></label>
      </div>
      <div className={cx(tipo !== 'mtproto' && 'oculto')} id="proxyMtproto">
        <label>Secret<input id="proxySegredo" ref={segredo} type="password" autoComplete="off" spellCheck={false} placeholder={guardado || 'hex or base64 secret'} /></label>
        <p className="dica">FakeTLS secrets (starting with <b>ee</b>) are not supported yet: use a plain or <b>dd</b> secret, or a SOCKS5 proxy.</p>
      </div>
      <p className={cx('erro-inline', erro === null && 'oculto')} id="proxyErro">{erro}</p>
      <div className="acoes">
        <button className="sec" id="btTestarProxy" disabled={testando} onClick={aoTestar}>Test</button>
        <button className="prim" id="btSalvarProxy" disabled={salvando} onClick={aoSalvar}>Save</button>
      </div>
    </div>
  );
}

/** Options card. */
export function CartaoProxy({ visivel }: { visivel: boolean }) {
  return (
    <div className="cartao" id="cartaoProxy">
      <h2>Connection (proxy)</h2>
      <p className="dica">Use a SOCKS5 or MTProto proxy if Telegram is blocked or slow on your network. Changing it reconnects Tele2Drive; wait for uploads to finish first.</p>
      {visivel && <FormProxy />}
    </div>
  );
}

/** Compact entry on the login screen: signing in fails where Telegram is blocked. */
export function ConexaoLogin() {
  const [aberto, setAberto] = useState(false);
  return (
    <div className="cartao" id="passoConexao">
      <div className="acoes">
        <button className="sec" id="btConexao" aria-expanded={aberto} onClick={() => setAberto((a) => !a)}>{aberto ? 'Hide connection settings' : 'Connection settings (proxy)'}</button>
      </div>
      {aberto && <FormProxy />}
    </div>
  );
}
