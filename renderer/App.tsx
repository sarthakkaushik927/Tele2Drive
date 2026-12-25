import React from 'react';
import { DrivePanel } from './components/DrivePanel';
import { LoginPanel } from './components/LoginPanel';
import { Footer, Header, LogPanel, Toast } from './components/Shell';
import { SettingsPanel } from './components/SettingsPanel';
import { SyncPanel } from './components/SyncPanel';
import { UpdatesPanel } from './components/UpdatesPanel';
import { logado, useLoja } from './store';

/**
 * Root layout. It only re-renders when the visible screen changes; each panel subscribes to the
 * slice of the engine state it shows, so progress ticks never re-render the whole tree.
 */
export function App() {
  const v = useLoja((l) => ({ temEstado: !!l.estado, logado: logado(l.estado), tela: l.tela }));
  const tela = v.logado ? v.tela : null;
  return (
    <>
      <Header />
      <main>
        <LoginPanel visivel={v.temEstado && !v.logado && v.tela !== 'atualizacoes'} />
        <DrivePanel visivel={tela === 'unidade'} />
        <SyncPanel visivel={tela === 'sync'} />
        <SettingsPanel visivel={tela === 'opcoes'} />
        <LogPanel visivel={tela === 'registro'} />
        <UpdatesPanel visivel={v.tela === 'atualizacoes'} />
        <Toast />
      </main>
      <Footer />
    </>
  );
}
