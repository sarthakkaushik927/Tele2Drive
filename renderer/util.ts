import { useCallback, useRef, useState } from 'react';

export const fmt = (b: number | null | undefined): string => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
};

/** Rough time left: "40 s", "12 min", "3 h 5 min". */
export const duracao = (s: number): string => {
  if (s < 60) return `${Math.max(1, Math.round(s))} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
};

export const num = (n: number | null | undefined) => (n || 0).toLocaleString('en-US');

export const quando = (t: number | null | undefined) =>
  (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '');

export function normalizaTelefone(p: string): string | null {
  const s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) return null;
  return '+' + d;
}

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** Wraps an async action so its button is disabled while it runs (and cannot be double-clicked). */
export function useAcao(): [boolean, <T>(fn: () => Promise<T>) => Promise<T | undefined>] {
  const [ocupado, setOcupado] = useState(false);
  const rodando = useRef(false);
  const executar = useCallback(async <T,>(fn: () => Promise<T>) => {
    if (rodando.current) return undefined;
    rodando.current = true; setOcupado(true);
    try { return await fn(); } finally { rodando.current = false; setOcupado(false); }
  }, []);
  return [ocupado, executar];
}

/** Focuses an element once the current update has been committed and painted. */
export const focarDepois = (el: HTMLElement | null) => setTimeout(() => el?.focus(), 50);
