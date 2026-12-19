// Shared helpers for the TypeScript tests.
import assert from 'node:assert/strict';

/** Runs an async test body, printing a final marker and exiting with a status code. */
export function executar(nome: string, corpo: () => Promise<void> | void): void {
  Promise.resolve()
    .then(corpo)
    .then(() => { console.log(`${nome}: TUDO OK`); process.exit(0); })
    .catch((e: unknown) => { console.error(`${nome}: FALHOU:`, e); process.exit(1); });
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export { assert };
