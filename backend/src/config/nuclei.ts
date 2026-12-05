import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { FalhaScanner } from './scannerReal.js';
import {
  alvoNaoRespondeu,
  estatisticaNuclei,
  percentualNuclei,
  type EstatisticaNuclei,
} from '../models/varreduraReal.model.js';

// Cliente do Nuclei (W01): o UNICO lugar de src/ que executa um processo. So o worker o alcanca
// (services/varreduraReal.service.ts); a API (src/app.ts) nunca importa este arquivo, e o
// tests/seguranca/superficie-nao-aplicavel.test.ts confere isso no grafo de imports.
// Nunca por shell; binario fixo (NUCLEI_BIN), argumentos em lista, e o unico valor variavel e a URL
// base da allowlist do operador (VARREDURA_REAL_ALVOS), nunca texto vindo de requisicao.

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
    '-rate-limit', process.env.NUCLEI_RATE_LIMIT || '20',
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
