import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('Renderer root is missing');

// The controller attaches IPC-driven DOM listeners after React commits the layout.
const root = createRoot(container);
flushSync(() => root.render(<App />));

const { render, salvarChave, checarAtualizacao } = await import('./controller.js');
export { render, salvarChave, checarAtualizacao };
