/** Rejects with ETIMEDOUT after `ms`, or as soon as `parada` (cancellation) settles. */
export function comPrazo<T>(promise: Promise<T>, ms: number, parada?: Promise<unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error('Telegram request timed out'), { code: 'ETIMEDOUT' })), ms);
    const fim = () => clearTimeout(t);
    promise.then((v) => { fim(); resolve(v); }, (e) => { fim(); reject(e); });
    if (parada) void parada.then(() => { fim(); reject(new Error('Upload cancelled')); });
  });
}
