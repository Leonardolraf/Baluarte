import { msDoAmbiente } from '../utils/ambiente.js';
import {
  ConfiguracaoVarreduraInvalida,
  lerAlvosAutorizados,
  lerFerramentas,
  type AlertaZap,
  type AlvoAutorizado,
  type Ferramenta,
} from '../models/varreduraReal.model.js';

// Varredura web REAL (W01): configuracao por ambiente e o cliente do OWASP ZAP (API REST do
// daemon). So o worker (src/worker.ts) usa o cliente; a API so le a configuracao para aceitar ou
// recusar o pedido. O cliente do Nuclei (processo filho) fica em config/nuclei.ts, fora do
// alcance da API (tests/seguranca/superficie-nao-aplicavel.test.ts confere o grafo de imports).
//
// Desligado por omissao: sem VARREDURA_REAL=1 nao ha modo real, e sem VARREDURA_REAL_ALVOS
// nenhum host e autorizado. As URLs dos scanners sao sobrescreviveis para os testes usarem um ZAP
// falso local e um "nuclei" falso (script node).

/** Modo real ligado? So o valor exato "1" liga. */
export function modoRealLigado(): boolean {
  return process.env.VARREDURA_REAL === '1';
}

/** Allowlist lida do ambiente (lanca ConfiguracaoVarreduraInvalida se estiver fora do formato). */
export function alvosAutorizados(): AlvoAutorizado[] {
  return lerAlvosAutorizados(process.env.VARREDURA_REAL_ALVOS);
}

export function ferramentasLigadas(): Ferramenta[] {
  return lerFerramentas(process.env.VARREDURA_REAL_FERRAMENTAS);
}

/** Confere a configuracao inteira (o worker chama na subida e recusa subir se algo falhar). */
export function validarConfiguracaoReal(): { alvos: AlvoAutorizado[]; ferramentas: Ferramenta[] } {
  if (!modoRealLigado()) throw new ConfiguracaoVarreduraInvalida('VARREDURA_REAL não é "1": o modo real está desligado');
  const alvos = alvosAutorizados();
  if (alvos.length === 0) throw new ConfiguracaoVarreduraInvalida('VARREDURA_REAL_ALVOS vazia: nenhum alvo autorizado');
  const ferramentas = ferramentasLigadas();
  if (ferramentas.includes('zap') && !(process.env.ZAP_API_KEY ?? '').trim())
    throw new ConfiguracaoVarreduraInvalida('ZAP_API_KEY vazia: a API do ZAP precisa de chave');
  return { alvos, ferramentas };
}

/** Tempo maximo de uma varredura real inteira (padrao 30 min). */
export function tempoMaximoVarreduraMs(): number {
  return msDoAmbiente('VARREDURA_REAL_TEMPO_MAX_MS', 30 * 60_000);
}

/** Sem heartbeat do worker ha mais que isto, a varredura em andamento e dada como abandonada (padrao 10 min). */
export function abandonoVarreduraMs(): number {
  return msDoAmbiente('VARREDURA_REAL_ABANDONO_MS', 10 * 60_000);
}

/** Intervalo entre as procuras de varredura na fila (padrao 5 s). */
export function intervaloWorkerMs(): number {
  return msDoAmbiente('VARREDURA_REAL_INTERVALO_MS', 5_000);
}

// ---- OWASP ZAP (daemon) ------------------------------------------------------------------

export class FalhaScanner extends Error {}

function urlZap(): string {
  return (process.env.ZAP_API_URL ?? 'http://zap:8090').replace(/\/+$/, '');
}

/** Chamada a API JSON do ZAP. A chave vai no cabecalho, nunca na URL (nao aparece em log de proxy). */
async function zap<T>(caminho: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${urlZap()}/JSON/${caminho}/`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { 'X-ZAP-API-Key': process.env.ZAP_API_KEY ?? '' },
      redirect: 'error',
      signal: AbortSignal.timeout(msDoAmbiente('ZAP_TIMEOUT_MS', 60_000)),
    });
  } catch (e) {
    throw new FalhaScanner(`OWASP ZAP indisponível (${(e as Error).message})`);
  }
  const corpo = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok || !corpo) {
    const msg = corpo && typeof corpo.message === 'string' ? corpo.message : `HTTP ${r.status}`;
    throw new FalhaScanner(`OWASP ZAP recusou ${caminho}: ${msg}`);
  }
  return corpo as T;
}

export const clienteZap = {
  async versao(): Promise<string> {
    return (await zap<{ version: string }>('core/view/version')).version;
  },
  /** Sessao nova: os alertas de varreduras anteriores nao se misturam com os desta. */
  async novaSessao(): Promise<void> {
    await zap('core/action/newSession', { name: '', overwrite: 'true' });
  },
  /** Contexto que inclui SO a URL base autorizada (o spider nao sai dele). */
  async criarContexto(nome: string, urlBase: string): Promise<void> {
    await zap('context/action/newContext', { contextName: nome });
    const escapada = urlBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await zap('context/action/includeInContext', { contextName: nome, regex: `^${escapada}(/.*)?$` });
  },
  async acessar(url: string): Promise<void> {
    await zap('core/action/accessUrl', { url, followRedirects: 'false' });
  },
  async iniciarSpider(url: string, contexto: string, maxMinutos: number): Promise<string> {
    await zap('spider/action/setOptionMaxDuration', { Integer: String(maxMinutos) });
    return (await zap<{ scan: string }>('spider/action/scan', { url, contextName: contexto, recurse: 'true', subtreeOnly: 'false' })).scan;
  },
  async statusSpider(id: string): Promise<number> {
    return Number((await zap<{ status: string }>('spider/view/status', { scanId: id })).status);
  },
  async pararSpider(id: string): Promise<void> {
    await zap('spider/action/stop', { scanId: id }).catch(() => undefined);
  },
  async registrosPassivosPendentes(): Promise<number> {
    return Number((await zap<{ recordsToScan: string }>('pscan/view/recordsToScan')).recordsToScan);
  },
  /** Todos os alertas da URL base, paginados. */
  async alertas(urlBase: string): Promise<AlertaZap[]> {
    const todos: AlertaZap[] = [];
    for (let inicio = 0; ; inicio += 500) {
      const { alerts } = await zap<{ alerts: AlertaZap[] }>('alert/view/alerts', { baseurl: urlBase, start: String(inicio), count: '500' });
      todos.push(...alerts);
      if (alerts.length < 500) return todos;
    }
  },
};
export type ClienteZap = typeof clienteZap;
