import React, { useRef, useState } from 'react';
import { chamar, toast, useLoja } from '../store';
import { cx, useAcao } from '../util';

const AVISO_CACHE = 'Files waiting to upload stay unencrypted in the local cache until they finish uploading; use full-disk encryption (BitLocker/FileVault/LUKS) to protect them.';

const SENHAS = ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'] as const;
type CampoSenha = typeof SENHAS[number];

export function CartaoCifra() {
  const c = useLoja((l) => l.estado?.cifra ?? null);
  const refs = useRef<Partial<Record<CampoSenha, HTMLInputElement | null>>>({});
  const senha = (k: CampoSenha) => refs.current[k]?.value ?? '';
  const limpaSenhas = () => { for (const k of SENHAS) { const el = refs.current[k]; if (el) el.value = ''; } };
  const reg = (k: CampoSenha) => (el: HTMLInputElement | null) => { refs.current[k] = el; };
  const [cifrarLocal, setCifrarLocal] = useState<boolean | null>(null);

  const [ligando, ligar] = useAcao();
  const aoLigar = () => ligar(async () => {
    if (senha('cifraSenha1').length < 6) { toast('The password must be at least 6 characters.', true); return; }
    if (senha('cifraSenha1') !== senha('cifraSenha2')) { toast('The two passwords are not the same.', true); return; }
    if (!confirm('Write this password down somewhere safe. If you forget it, nobody can open the encrypted files. Turn on encryption?')) return;
    if (await chamar('cifraLigar', [senha('cifraSenha1')])) { limpaSenhas(); toast('Encryption on.'); }
  });
  const [desbloqueando, desbloquear] = useAcao();
  const aoDesbloquear = () => desbloquear(async () => {
    if (await chamar('cifraDesbloquear', [senha('cifraSenhaDesbloq')])) { limpaSenhas(); toast('Password accepted: the encrypted files open here now.'); }
  });
  const aoCifrar = async (v: boolean) => {
    setCifrarLocal(v);
    try {
      const r = await chamar(v ? 'cifraLigar' : 'cifraDesligar', ['']);
      if (r) toast(v ? 'The next files will be encrypted.' : 'Encryption off for the next uploads.');
    } finally { setCifrarLocal(null); }
  };
  const [trocando, trocar] = useAcao();
  const aoTrocar = () => trocar(async () => {
    if (senha('cifraNova1') !== senha('cifraNova2')) { toast('The two new passwords are not the same.', true); return; }
    if (await chamar('cifraTrocar', [senha('cifraAtual'), senha('cifraNova1')])) { limpaSenhas(); toast('Password changed.'); }
  });

  const status = !c ? '' : !c.existe ? 'Off.'
    : c.precisaSenha ? 'This account has encrypted files. Enter the password to open them on this computer.'
    : c.ligado ? '🔒 On: the next uploaded files are encrypted.' : 'Off for the next uploads (files already encrypted still open).';
  return (
    <div className="cartao">
      <p className="dica">Optional, and off by default. When you turn it on, every file you upload is <b>encrypted here on your computer</b> (AES-256) before going to Telegram. There it stays as a scrambled file with a random name: <b>nobody can open it</b>, not even Telegram itself, nor anyone who gets into your account. It only opens through TeleDrive, with your account and your encryption password.</p>
      <div className="aviso">If you forget that password, the encrypted files cannot be recovered by anyone. And they don't open in the Telegram app on your phone, only through TeleDrive. Files already in the drive don't change: it applies to the next uploads.</div>
      <p className="dica" id="cifraStatus">{status}</p>
      <div id="cifraNova" className={cx(!(c && !c.existe) && 'oculto')}>
        <div className="linha">
          <label>Create a password (at least 6 characters)<input type="password" id="cifraSenha1" ref={reg('cifraSenha1')} autoComplete="new-password" /></label>
          <label>Repeat the password<input type="password" id="cifraSenha2" ref={reg('cifraSenha2')} autoComplete="new-password" /></label>
        </div>
        <p className="dica" id="avisoCacheCifraNova">{AVISO_CACHE}</p>
        <div className="acoes"><button className="prim" id="btCifraLigar" disabled={ligando} onClick={aoLigar}>Turn on encryption</button></div>
      </div>
      <div id="cifraDesbloq" className={cx(!c?.precisaSenha && 'oculto')}>
        <div className="linha"><label>Encryption password<input type="password" id="cifraSenhaDesbloq" ref={reg('cifraSenhaDesbloq')} autoComplete="off" /></label></div>
        <div className="acoes"><button className="prim" id="btCifraDesbloq" disabled={desbloqueando} onClick={aoDesbloquear}>Unlock on this computer</button></div>
      </div>
      <div id="cifraAtiva" className={cx(!(c && c.existe && c.desbloqueada) && 'oculto')}>
        <label className="chave"><input type="checkbox" id="optCifrar" checked={cifrarLocal ?? !!c?.ligado} disabled={cifrarLocal !== null} onChange={(e) => void aoCifrar(e.target.checked)} /> Encrypt the next uploaded files</label>
        <div className={cx('aviso', !(cifrarLocal ?? !!c?.ligado) && 'oculto')} id="avisoCacheCifra">{AVISO_CACHE}</div>
        <details>
          <summary>Change password</summary>
          <div className="linha">
            <label>Current password<input type="password" id="cifraAtual" ref={reg('cifraAtual')} autoComplete="off" /></label>
            <label>New password<input type="password" id="cifraNova1" ref={reg('cifraNova1')} autoComplete="new-password" /></label>
            <label>Repeat the new one<input type="password" id="cifraNova2" ref={reg('cifraNova2')} autoComplete="new-password" /></label>
          </div>
          <div className="acoes"><button className="sec" id="btCifraTrocar" disabled={trocando} onClick={aoTrocar}>Change password</button></div>
        </details>
      </div>
    </div>
  );
}
