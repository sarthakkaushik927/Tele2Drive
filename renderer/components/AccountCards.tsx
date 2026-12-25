import React, { useRef } from 'react';
import { api } from '../api';
import { salvarChaveApi } from '../actions';
import { chamar, recarregarEstado, recarregarOpcoes, toast, useLoja } from '../store';
import { useAcao } from '../util';

export function CartaoChaveApi() {
  const k = useLoja((l) => l.estado?.apiKey ?? null);
  const idRef = useRef<HTMLInputElement>(null);
  const hashRef = useRef<HTMLInputElement>(null);
  const [salvando, salvar] = useAcao();
  const aoSalvar = () => salvar(async () => {
    if (await salvarChaveApi(idRef.current?.value ?? '', hashRef.current?.value ?? '', false)) {
      if (idRef.current) idRef.current.value = '';
      if (hashRef.current) hashRef.current.value = '';
    }
  });
  const [limpando, limpar] = useAcao();
  const aoLimpar = () => limpar(async () => {
    if (!confirm('Go back to the key built into this copy? You will be signed out if you are logged in.')) return;
    if (await chamar('limparChaveApi', [])) { toast('Back to the built-in key.'); recarregarOpcoes(); await recarregarEstado(); }
  });
  return (
    <div className="cartao">
      <h2>Telegram app key</h2>
      <p className="dica" id="chaveIntro">{!k ? 'TeleDrive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org.'
        : k.source === 'none' ? 'This build does not include an app key. Register your own at my.telegram.org (API development tools) and paste api_id and api_hash below.'
        : 'TeleDrive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org. This build ships with one; you can use your own instead.'}</p>
      <p className="dica" id="chaveStatus">{!k ? '' : k.source === 'user' ? `Using your own key (api_id ${k.apiId}).`
        : k.source === 'builtin' ? `Using the key built into this copy (api_id ${k.apiId}).`
        : 'No app key yet: enter your own below to be able to sign in.'}</p>
      <details className="avancado" id="chaveDetalhes" open={k ? k.source !== 'builtin' : undefined}>
        <summary>Use my own api_id and api_hash</summary>
        <div className="linha">
          <label>api_id<input id="apiId" ref={idRef} inputMode="numeric" placeholder="1234567" autoComplete="off" /></label>
          <label>api_hash<input id="apiHash" ref={hashRef} type="password" placeholder="32 hex characters" autoComplete="off" /></label>
        </div>
        <p className="dica">Get them at my.telegram.org → API development tools. Keep api_hash private: it is never shown again after saving. Changing the key signs you out.</p>
        <div className="acoes">
          <button className="prim" id="btSalvarChave" disabled={salvando} onClick={aoSalvar}>Save key</button>
          <button className="sec" id="btLimparChave" disabled={limpando || (!!k && k.source !== 'user')} onClick={aoLimpar}>Use the built-in key</button>
        </div>
      </details>
    </div>
  );
}

export function CartaoConta() {
  const canal = useLoja((l) => l.estado?.channel?.title ?? 'TeleDrive');
  const [salvando, salvar] = useAcao();
  const [saindo, sair] = useAcao();
  const aoSair = () => sair(async () => {
    if (!confirm('Sign out? The drive will be unmounted. The files stay in the Telegram channel.')) return;
    await chamar('sair', []);
  });
  return (
    <div className="cartao">
      <h2>Account and data</h2>
      <p className="dica">Files are stored in the private channel <b id="nomeCanal">{canal}</b>. The index (names and folders) is also saved in the channel, pinned.</p>
      <div className="acoes">
        <button className="sec" id="btBackup" disabled={salvando} onClick={() => salvar(async () => { if (await chamar('backup', [])) toast('Index saved to the channel.'); })}>Save index to Telegram now</button>
        <button className="sec" id="btDados" onClick={() => void api.abrirDados()}>Open data folder</button>
        <button className="perigo" id="btSair" disabled={saindo} onClick={aoSair}>Sign out</button>
      </div>
    </div>
  );
}
