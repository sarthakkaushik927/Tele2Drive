import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { api } from './api';
import { checarAtualizacao, render, salvarChaveApi } from './actions';
import { iniciarVisibilidade, mudar, receberEstado, recarregarEstado, segurarQr, toast } from './store';

const container = document.getElementById('root');
if (!container) throw new Error('Renderer root is missing');

const root = createRoot(container);
flushSync(() => root.render(<App />));

// Engine pushes are coalesced per frame and paused while the window is hidden (see store.ts).
iniciarVisibilidade();
api.aoMudarEstado(receberEstado);
api.aoErro((m) => { toast(m, true); segurarQr(); });
void recarregarEstado();
api.aoProgressoAtualizacao((progress) => mudar({ atualizacao: progress }));
void checarAtualizacao();

/**
 * Backwards-compatible helper: saves the app key typed into the two given inputs.
 * The components call `salvarChaveApi` directly.
 */
async function salvarChave(idEl: string, hashEl: string, _botao?: unknown, primeiraVez = false) {
  const id = document.getElementById(idEl) as HTMLInputElement | null;
  const hash = document.getElementById(hashEl) as HTMLInputElement | null;
  const ok = await salvarChaveApi(id?.value ?? '', hash?.value ?? '', primeiraVez);
  if (ok) { if (id) id.value = ''; if (hash) hash.value = ''; }
  return ok;
}

// Used by the UI probes in build/, which load this page in a hidden window.
export { render, salvarChave, checarAtualizacao };
