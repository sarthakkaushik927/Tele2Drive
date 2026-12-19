import React from "react";

function Header() {
  return (
    <header className="topo shrink-0">
      <div className="marca flex items-center">
        <img src="../assets/icon.png" alt="" />
        <div><b>Tele2Drive</b><small>Telegram as a drive</small></div>
      </div>
      <nav>
        <button className="nav ativo" data-tela="unidade">Drive</button>
        <button className="nav" data-tela="sync">Sync</button>
        <button className="nav" data-tela="opcoes">Options</button>
        <button className="nav" data-tela="registro">Log</button>
      </nav>
      <div className="usuario" id="usuario"></div>
    </header>
  );
}

function UpdateBanner() {
  return (
    <div className="aviso atualizacao oculto" id="avisoAtualizacao">
        <span id="txtAtualizacao"></span>
        <button className="prim" id="btBaixarAtualizacao">Download</button>
        <button className="sec" id="btIgnorarAtualizacao">Skip this version</button>
      </div>
  );
}

function LoginPanel() {
  return (
    <section id="telaLogin" className="tela oculto">
        <h1>Sign in to <span className="neon">Telegram</span></h1>
        <p className="sub">After signing in everything is automatic: the private channel <b>Tele2Drive</b> is created in your account and the drive is mounted.</p>
        <div className="aviso beta">⚠️ <b>Beta version.</b> Tele2Drive is still being tested: only use it with files you have a copy of somewhere else. Don't put your only personal or important files here for now.</div>
        <p className="erro-inline oculto" id="semChave">This copy has no Telegram app key yet. Enter your own api_id and api_hash below to be able to sign in.</p>
        <div className="cartao oculto" id="passoChave">
          <h2>Telegram app key</h2>
          <p className="dica">Tele2Drive talks to Telegram with an app key registered at <b>my.telegram.org</b> → API development tools. Create one (free), then paste the two values here. They are stored on this computer only.</p>
          <div className="linha">
            <label>api_id<input id="apiIdLogin" inputMode="numeric" placeholder="1234567" autoComplete="off" /></label>
            <label>api_hash<input id="apiHashLogin" type="password" placeholder="32 hex characters" autoComplete="off" /></label>
          </div>
          <p className="erro-inline oculto" id="erroChave"></p>
          <div className="acoes"><button className="prim" id="btSalvarChaveLogin">Save and continue</button><button className="sec oculto" id="btCancelarChave">Back to sign in</button></div>
        </div>
        <div className="cartao oculto" id="passoReconectando">
          <h2>Signing in to your account...</h2>
          <p className="dica" id="dicaReconectando">Using your saved login. No need to scan again.</p>
          <div className="barra"><i className="anda"></i></div>
          <div className="acoes"><button className="sec" id="btOutraConta">Sign in with another account</button></div>
        </div>
        <div className="abas" id="abas">
          <button className="aba ativo" data-aba="qr">QR Code</button>
          <button className="aba" data-aba="tel">Phone</button>
        </div>
        <div className="cartao qrcartao" id="passoQr">
          <div className="qrbox"><img id="qrImg" alt="Login QR Code" /><div id="qrCarregando" className="qrcarr">Generating QR Code…</div></div>
          <ol className="passos">
            <li>Open <b>Telegram</b> on your phone.</li>
            <li>Go to <b>Settings → Devices → Link Desktop Device</b>.</li>
            <li>Point your camera at this QR Code.</li>
          </ol>
        </div>
        <div className="cartao oculto" id="passoTel">
          <h2>Your number</h2>
          <label>Your Telegram number (with country code)<input id="tel" placeholder="+1 555 000 0000" inputMode="tel" autoComplete="off" /></label>
          <p className="dica" id="telPrevia"></p>
          <div className="acoes"><button className="prim" id="btCodigo">Send code</button></div>
        </div>
        <div className="cartao oculto" id="passoCod">
          <h2>Code</h2>
          <p className="dica" id="dicaCod">Enter the code that arrived in your Telegram app.</p>
          <label>Code<input id="cod" inputMode="numeric" maxLength="8" placeholder="12345" /></label>
          <div className="acoes"><button className="prim" id="btEntrar">Sign in</button><button className="sec" id="btVoltarTel">Back</button></div>
        </div>
        <div className="cartao oculto" id="passoSenha">
          <h2>Two-step verification</h2>
          <p className="dica">Your account has a two-step password. Enter it to finish.</p>
          <label>Telegram cloud password<input id="senha" type="password" autoComplete="off" /></label>
          <div className="acoes"><button className="prim" id="btSenha">Confirm</button></div>
        </div>
        <div className="acoes oculto" id="linhaTrocarChave"><button className="sec" id="btTrocarChave">Change app key</button></div>
      </section>
  );
}

function DrivePanel() {
  return (
    <section id="telaUnidade" className="tela oculto">
        <div className="aviso beta">⚠️ <b>Beta version.</b> Tele2Drive is still being tested: only use it with files you have a copy of somewhere else. Don't put your only personal or important files here for now.</div>
        <div className="disco" id="disco">
          <div className="disco-icone"><img src="../assets/icon.png" alt="" /></div>
          <div className="disco-info">
            <h1 id="discoTitulo">Tele2Drive</h1>
            <p id="discoSub" className="sub">Unmounted</p>
            <div className="barra"><i style={{ width: "2%" }}></i></div>
            <small id="discoUso">∞ free</small>
          </div>
          <div className="disco-acoes">
            <label className="letra">Letter<select id="letra"></select></label>
            <button className="prim" id="btMontar">Mount drive</button>
            <button className="sec oculto" id="btAbrir">Open in Explorer</button>
            <button className="sec oculto" id="btDesmontar">Unmount</button>
          </div>
        </div>

        <div className="grade">
          <div className="numero"><b id="nArq">0</b><span>files</span></div>
          <div className="numero"><b id="nPastas">0</b><span>folders</span></div>
          <div className="numero"><b id="nUso">0 B</b><span>on Telegram</span></div>
          <div className="numero"><b id="nModo">—</b><span>mode</span></div>
        </div>

        <div className="cartao">
          <h2>Transfers</h2>
          <div id="atividade" className="atividade"><p className="vazio">No transfers right now.</p></div>
        </div>
        <div className="aviso oculto" id="avisoWinfsp">
          <span>The <b>WinFsp</b> component is missing: without it the drive only accepts files up to 50 MB. It ships with Tele2Drive, just install it (Windows will ask for permission).</span>
          <button className="prim" id="btWinfsp">Install WinFsp</button>
        </div>
      </section>
  );
}

function SyncPanel() {
  return (
    <section id="telaSync" className="tela oculto">
        <h1>Sync</h1>
        <p className="sub">Brings into the drive the files you already have on Telegram, organized into folders. Nothing is re-uploaded and no extra space is used.</p>
        <div className="cartao">
          <h2>How it looks in the drive</h2>
          <p className="dica caminho">Tele2Drive\Telegram\<b>Chat name</b>\Photos · Videos · Music · Documents · Programs · Archives · Other</p>
          <p className="dica">Deleting a file from that folder only removes it from the drive: the original message stays on Telegram. Stickers, GIFs, voice notes and round videos are left out.</p>
          <div className="sync-status" id="syncStatus">Not synced yet.</div>
          <div className="barra oculto" id="syncBarra"><i className="anda"></i></div>
          <div className="acoes">
            <button className="prim" id="btSincronizar">Sync now</button>
          </div>
          <h2>Schedule</h2>
          <label className="chave"><input type="checkbox" id="optSyncAuto" /> Sync automatically</label>
          <div className="linha" id="agenda">
            <label>When<select id="syncModo"><option value="intervalo">At an interval</option><option value="horario">Every day at a time</option></select></label>
            <label id="lblIntervalo">Interval<select id="syncIntervalo">
              <option value="5">5 minutes</option><option value="15">15 minutes</option><option value="30">30 minutes</option><option value="60">1 hour</option>
              <option value="120">2 hours</option><option value="360">6 hours</option><option value="720">12 hours</option><option value="1440">Once a day</option>
            </select></label>
            <label id="lblHorario" className="oculto">Time<input type="time" id="syncHorario" defaultValue="03:00" /></label>
          </div>
          <div className="acoes"><button className="sec" id="btSalvarAgenda">Save schedule</button></div>
          <p className="dica" id="syncProxima"></p>
        </div>
        <div className="cartao">
          <h2>Folders = private channels</h2>
          <p className="dica">Every folder you create in the drive (outside the Telegram folder) becomes a <b>private channel</b> with the same name, and its files are stored there. And every private channel you create on Telegram, even from your phone, becomes a folder here. What you send in the channel shows up in the folder, and what you delete in the channel disappears from the folder. Renaming the folder renames the channel.</p>
          <p className="dica">Deleting the whole folder only removes it from the drive: the channel stays on Telegram, with everything, and you can bring it back here.</p>
          <div className="convs" id="listaPastas"><p className="vazio">No folders yet. Create a folder in the drive or a private channel on Telegram.</p></div>
        </div>
        <div className="cartao">
          <h2>Chats to sync</h2>
          <p className="dica">Pick where to bring files from (they go into the Telegram folder). Your private channels don't show up here because they already became folders.</p>
          <div className="linha">
            <input id="filtroConv" placeholder="Search chats..." spellCheck={false} />
            <button className="sec" id="btMarcarMeus">Only mine</button>
            <button className="sec" id="btDesmarcar">Uncheck all</button>
          </div>
          <div className="convs" id="listaConv"><p className="vazio">Open this tab while signed in to load your chats.</p></div>
          <div className="acoes"><button className="sec" id="btSalvarConv">Save selection</button></div>
        </div>
        <div className="cartao">
          <h2>Other computers</h2>
          <p className="dica">Install Tele2Drive on the other computer and sign in with the <b>same account</b>. The drive shows up the same, with the same folders and files. What you change on one computer shows up on the other in about 1 minute.</p>
          <div className="acoes"><button className="sec" id="btBuscar">Check for changes now</button></div>
        </div>
      </section>
  );
}

function OptionsPanel() {
  return (
    <section id="telaOpcoes" className="tela oculto">
        <h1>Options</h1>
        <div className="cartao">
          <label className="chave"><input type="checkbox" id="optAutoMount" /> Mount the drive automatically on startup</label>
          <label className="chave"><input type="checkbox" id="optAutoStart" /> Start at login (minimized to the tray)</label>
          <label>Mounted drive label<input id="optVolumeLabel" placeholder="Tele2Drive" maxLength={32} /></label>
          <h2>How copies go to Telegram</h2>
          <label className="chave opcao"><input type="radio" name="modoEnvio" value="direto" /><span><b>Direct upload (recommended)</b><br /><small>Files are staged locally before upload to support retrying and large files. Keep enough free space in your selected cache folder; completed uploads are cleaned up.</small></span></label>
          <label className="chave opcao"><input type="radio" name="modoEnvio" value="cache" /><span><b>With disk cache</b><br /><small>Keep a full read and write cache for faster copying, background uploads, and editing files in place (Word, Excel). This uses more space in the cache folder.</small></span></label>
          <label id="lblCache" className="oculto">Maximum upload cache size (GB)<input id="optCache" type="number" min="1" max="500" /></label>
          <h2>Read cache (icons and thumbnails)</h2>
          <p className="dica">Stores only the beginning of each file (what Windows uses for thumbnails and file information), so folders open fast. Choose how much space it may use.</p>
          <label>Maximum size<select id="optPrevias">
            <option value="0">Off (nothing is stored)</option><option value="256">256 MB</option><option value="512">512 MB</option><option value="1024">1 GB</option>
            <option value="2048">2 GB</option><option value="5120">5 GB</option><option value="10240">10 GB</option>
          </select></label>
          <p className="dica" id="infoPrevias"></p>
          <h2>Cache folder</h2>
          <p className="dica">To avoid filling drive C:, put the cache on another drive (e.g. D:).</p>
          <p className="dica caminho" id="infoPastaCache"></p>
          <div className="acoes"><button className="sec" id="btPastaCache">Choose another folder...</button><button className="sec" id="btPastaPadrao">Use the default folder</button></div>
          <h2>Icons and thumbnails</h2>
          <label className="chave"><input type="checkbox" id="optMiniaturas" /> Preload icons and thumbnails for opened folders (Windows)</label>
          <p className="dica">Optional. Off by default to avoid background disk, CPU and network activity.</p>
          <p className="dica" id="infoMiniaturas"></p>
          <div className="acoes"><button className="prim" id="btSalvarOpc">Save</button><button className="sec" id="btLimparPrevias">Clear read cache</button></div>
        </div>
        <div className="cartao">
          <h2>File encryption (optional)</h2>
          <p className="dica">Comes turned off. When you turn it on, every file you upload is <b>encrypted here on your computer</b> (AES-256) before going to Telegram. There it stays as a scrambled file with a random name: <b>nobody can open it</b>, not even Telegram itself, nor anyone who gets into your account. It only opens through Tele2Drive, with your account and your encryption password.</p>
          <div className="aviso">If you forget that password, the encrypted files cannot be recovered by anyone. And they don't open in the Telegram app on your phone, only through Tele2Drive. Files already in the drive don't change: it applies to the next uploads.</div>
          <p className="dica" id="cifraStatus"></p>
          <div id="cifraNova" className="oculto">
            <div className="linha">
              <label>Create a password (at least 6 characters)<input type="password" id="cifraSenha1" autoComplete="new-password" /></label>
              <label>Repeat the password<input type="password" id="cifraSenha2" autoComplete="new-password" /></label>
            </div>
            <div className="acoes"><button className="prim" id="btCifraLigar">Turn on encryption</button></div>
          </div>
          <div id="cifraDesbloq" className="oculto">
            <div className="linha"><label>Encryption password<input type="password" id="cifraSenhaDesbloq" autoComplete="off" /></label></div>
            <div className="acoes"><button className="prim" id="btCifraDesbloq">Unlock on this computer</button></div>
          </div>
          <div id="cifraAtiva" className="oculto">
            <label className="chave"><input type="checkbox" id="optCifrar" /> Encrypt the next uploaded files</label>
            <details>
              <summary>Change password</summary>
              <div className="linha">
                <label>Current password<input type="password" id="cifraAtual" autoComplete="off" /></label>
                <label>New password<input type="password" id="cifraNova1" autoComplete="new-password" /></label>
                <label>Repeat the new one<input type="password" id="cifraNova2" autoComplete="new-password" /></label>
              </div>
              <div className="acoes"><button className="sec" id="btCifraTrocar">Change password</button></div>
            </details>
          </div>
        </div>
        <div className="cartao">
          <h2>Telegram app key</h2>
          <p className="dica" id="chaveIntro">Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org.</p>
          <p className="dica" id="chaveStatus"></p>
          <details className="avancado" id="chaveDetalhes">
            <summary>Use my own api_id and api_hash</summary>
            <div className="linha">
              <label>api_id<input id="apiId" inputMode="numeric" placeholder="1234567" autoComplete="off" /></label>
              <label>api_hash<input id="apiHash" type="password" placeholder="32 hex characters" autoComplete="off" /></label>
            </div>
            <p className="dica">Get them at my.telegram.org → API development tools. Keep api_hash private: it is never shown again after saving. Changing the key signs you out.</p>
            <div className="acoes">
              <button className="prim" id="btSalvarChave">Save key</button>
              <button className="sec" id="btLimparChave">Use the built-in key</button>
            </div>
          </details>
        </div>
        <div className="cartao">
          <h2>Account and data</h2>
          <p className="dica">Files are stored in the private channel <b id="nomeCanal">Tele2Drive</b>. The index (names and folders) is also saved in the channel, pinned.</p>
          <div className="acoes">
            <button className="sec" id="btBackup">Save index to Telegram now</button>
            <button className="sec" id="btDados">Open data folder</button>
            <button className="sec" id="btChecarAtualizacao">Check for updates</button>
            <button className="perigo" id="btSair">Sign out</button>
          </div>
        </div>
      </section>
  );
}

function LogPanel() {
  return (
    <section id="telaRegistro" className="tela oculto">
        <h1>Log</h1>
        <pre id="log" className="log"></pre>
      </section>
  );
}

function Footer() {
  return (
    <footer className="rodape shrink-0">
      <span>Modified by <b>dimzfrantic</b> · Based on Xerife TeleDisco</span>
      <span id="versaoApp">v0.11.1</span>
    </footer>
  );
}

export function App() {
  return (
    <>
      <Header />
      <main>
        <UpdateBanner />
        <LoginPanel />
        <DrivePanel />
        <SyncPanel />
        <OptionsPanel />
        <LogPanel />
        <div id="toast" className="toast oculto"></div>
      </main>
      <Footer />
    </>
  );
}
