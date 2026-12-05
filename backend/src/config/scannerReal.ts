import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { msDoAmbiente } from '../utils/ambiente.js';
import {
  ConfiguracaoVarreduraInvalida,
  lerAlvosAutorizados,
  lerFerramentas,
  type AlertaZap,
  type AlvoAutorizado,
  type Ferramenta,
  percentualNuclei,
  estatisticaNuclei,
  alvoNaoRespondeu,
  type EstatisticaNuclei,
} from '../models/varreduraReal.model.js';

// Varredura web REAL (W01): configuracao por ambiente e os clientes do OWASP ZAP (API REST do
// daemon) e do Nuclei (binario, em processo filho). So o worker (src/worker.ts) usa os clientes;
// a API so le a configuracao para aceitar ou recusar o pedido. Nada aqui roda na thread da API.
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

// ---- Nuclei (processo filho) ------------------------------------------------------------

export interface ExecucaoNuclei {
  versao: string;
  /** Linhas -jsonl de resultado (texto cru; a leitura e do model). */
  saida: string;
}

function binNuclei(): string {
  return process.env.NUCLEI_BIN || 'nuclei';
}

/**
 * Argumentos fixos do Nuclei. So o alvo autorizado (`-u`), sem seguir redirecionamento para fora,
 * sem interactsh (nenhum dado sai para servidor de terceiro), sem atualizar nada (modelos fixos na
 * imagem), sem os modelos de negacao de servico, fuzzing ou intrusivos, e com taxa limitada.
 */
export function argumentosNuclei(url: string): string[] {
  const args = [
    '-u', url,
    '-jsonl', '-silent', '-omit-raw', '-no-color',
    '-severity', 'low,medium,high,critical',
    '-exclude-tags', 'dos,fuzz,intrusive,oast',
    '-no-interactsh', '-disable-update-check',
    '-rate-limit', process.env.NUCLEI_RATE_LIMIT || '50',
    '-timeout', '10',
    // Sem o corte por erros do host: o corte padrao (30) encerra calado com codigo 0. O prazo
    // total (VARREDURA_REAL_TEMPO_MAX_MS) limita o tempo; o percentual final confere se terminou.
    '-no-mhe',
    '-stats', '-stats-json', '-stats-interval', '5',
  ];
  if (process.env.NUCLEI_TEMPLATES) args.push('-t', process.env.NUCLEI_TEMPLATES);
  return args;
}

function rodar(args: string[], prazoMs: number, aoLinha?: (linha: string) => void): Promise<{ codigo: number | null; saida: string }> {
  return new Promise((resolve, reject) => {
    const filho = spawn(binNuclei(), args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: process.env.HOME ?? '/tmp' } });
    let saida = '';
    let estourou = false;
    const prazo = setTimeout(() => {
      estourou = true;
      filho.kill('SIGKILL');
    }, prazoMs);
    for (const fluxo of [filho.stdout, filho.stderr]) {
      createInterface({ input: fluxo }).on('line', (linha) => {
        if (fluxo === filho.stdout) saida += `${linha}\n`;
        aoLinha?.(linha);
      });
    }
    filho.on('error', (e) => {
      clearTimeout(prazo);
      reject(new FalhaScanner(`Nuclei não pôde ser executado (${e.message})`));
    });
    filho.on('close', (codigo) => {
      clearTimeout(prazo);
      if (estourou) reject(new FalhaScanner(`Nuclei passou do tempo máximo (${Math.round(prazoMs / 1000)} s)`));
      else resolve({ codigo, saida });
    });
  });
}

export const clienteNuclei = {
  async versao(): Promise<string> {
    // A versao sai no stderr (log do Nuclei): junta as duas saidas.
    let tudo = '';
    await rodar(['-version', '-disable-update-check'], 30_000, (l) => (tudo += `${l}\n`));
    return tudo.match(/v?\d+\.\d+\.\d+/)?.[0] ?? 'desconhecida';
  },
  /** Roda contra a URL base; `aoLinha` recebe toda linha (resultado ou estatistica) em tempo real. */
  async varrer(url: string, prazoMs: number, aoLinha: (linha: string) => void): Promise<ExecucaoNuclei> {
    const versao = await clienteNuclei.versao();
    let ultimo: number | null = null;
    let estatistica: EstatisticaNuclei | null = null;
    const { codigo, saida } = await rodar(argumentosNuclei(url), prazoMs, (linha) => {
      const p = percentualNuclei(linha);
      if (p !== null) {
        ultimo = p;
        estatistica = estatisticaNuclei(linha) ?? estatistica;
      }
      aoLinha(linha);
    });
    if (codigo !== 0) throw new FalhaScanner(`Nuclei terminou com código ${codigo}`);
    // Medido em 04/12/2026 contra o Juice Shop: com o corte padrao de erros por host, o Nuclei
    // parou em 22% com codigo 0 e nenhum resultado. Terminar antes de 100% e varredura
    // incompleta, nunca "nada encontrado".
    if (ultimo !== null && ultimo < 100)
      throw new FalhaScanner(`Nuclei terminou em ${ultimo}% dos testes (alvo instável ou fora do ar): varredura incompleta, nada foi registrado`);
    // Medido no mesmo dia: o Juice Shop caiu no meio e o Nuclei "chegou a 100%" com 15.954 erros
    // em 12.485 requisicoes e nenhum resultado. Alvo que nao respondeu nao e alvo sem falha.
    const e = estatistica as EstatisticaNuclei | null;
    if (e && alvoNaoRespondeu(e))
      throw new FalhaScanner(`Nuclei teve ${e.erros} erros em ${e.requisicoes} requisições (alvo fora do ar ou instável): resultado não confiável, nada foi registrado`);
    return { versao, saida };
  },
};
export type ClienteNuclei = typeof clienteNuclei;
