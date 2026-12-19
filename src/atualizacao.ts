// Looks for a newer GitHub release and decides whether to tell the user about it.
// No Electron here on purpose: the network call is injectable and the rest is pure, so it can be
// tested offline in test/test-atualizacao.ts.

import https from 'node:https';

export const REPO = 'sarthakkaushik927/Tele2Drive';
export const INTERVALO_MS = 60 * 60 * 1000;        // check at most once an hour
const TIMEOUT_MS = 8000;
export const URL_PREFIXO = `https://github.com/${REPO}/releases/tag/`;
export const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
type UpdateCache = { checadoEm?: number; tag?: string; url?: string };

// "v0.11.0" -> [0, 11, 0]; anything unparseable -> null
export function parseVersao(v: unknown): [number, number, number] | null {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// -1 when a < b, 0 when equal (or either side unparseable), 1 when a > b
export function comparar(a: unknown, b: unknown): -1 | 0 | 1 {
  const pa = parseVersao(a);
  const pb = parseVersao(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  // CI releases have a monotonically increasing run number and attempt. A manually
  // built copy without this suffix is older than a published CI build of that version.
  const build = (v: unknown): [number, number] => {
    const m = String(v).match(/-ci\.(\d+)\.(\d+)$/);
    return m ? [Number(m[1]), Number(m[2])] : [0, 0];
  };
  const ca = build(a), cb = build(b);
  for (let i = 0; i < 2; i++) {
    if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1;
  }
  return 0;
}

// The cache is only good while it is younger than the interval.
export function precisaChecar(cache?: UpdateCache | null, agora = Date.now(), intervalo = INTERVALO_MS): boolean {
  const t = Number(cache && cache.checadoEm);
  if (!Number.isFinite(t) || t <= 0) return true;
  return agora - t >= intervalo;
}

// What to show the user: null, or { versao, url } for a release newer than the running one.
// A version the user chose to skip stays hidden until something even newer shows up.
export function avaliar({ atual, cache, ignorada }: { atual: string; cache?: UpdateCache | null; ignorada?: string | null }): { versao: string; url: string } | null {
  if (!cache || !cache.tag) return null;
  if (comparar(cache.tag, atual) <= 0) return null;
  if (ignorada && comparar(ignorada, cache.tag) >= 0) return null;
  return {
    versao: String(cache.tag).replace(/^v/i, ''),
    url: cache.url || URL_PREFIXO + cache.tag,
  };
}

// GET a JSON document. Follows one redirect (api.github.com does not need it today, but a
// self-hosted mirror might), fails on any non-200 and on timeouts.
export function httpJson(url: string, { timeout = TIMEOUT_MS }: { timeout?: number } = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const pedido = (alvo: string, saltos: number): void => {
      const req = https.get(alvo, {
        headers: {
          'User-Agent': 'Tele2Drive-update-check',
          Accept: 'application/vnd.github+json',
        },
        timeout,
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && saltos > 0) {
          res.resume();
          return pedido(res.headers.location, saltos - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let corpo = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { corpo += c; if (corpo.length > 512 * 1024) req.destroy(new Error('response too large')); });
        res.on('end', () => {
          try { resolve(JSON.parse(corpo)); } catch { reject(new Error('invalid JSON')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    };
    pedido(url, 1);
  });
}

// Newest published, non-prerelease release. Returns { tag, url } or throws.
export async function buscarRelease({ fetchJson }: { fetchJson?: (url: string) => Promise<unknown> } = {}) {
  const pegar = fetchJson || httpJson;
  const j = await pegar(API_URL);
  if (!j || typeof j !== 'object') throw new Error('empty response');
  const release = j as Record<string, unknown>;
  if (release.draft || release.prerelease) throw new Error('latest release is a draft or prerelease');
  if (!parseVersao(release.tag_name)) throw new Error(`unexpected tag: ${release.tag_name}`);
  const tag = String(release.tag_name);
  return { tag, url: typeof release.html_url === 'string' && release.html_url ? release.html_url : URL_PREFIXO + tag };
}
