import {
  abandonoVarreduraMs,
  clienteZap,
  FalhaScanner,
  tempoMaximoVarreduraMs,
  validarConfiguracaoReal,
  type ClienteZap,
} from '../config/scannerReal.js';
import { clienteNuclei, type ClienteNuclei } from '../config/nuclei.js';
import {
  achadosDoNuclei,
  achadosDoZap,
  alvoDoHost,
  ConfiguracaoVarreduraInvalida,
  ETAPA_REAL,
  lerJsonlNuclei,
  percentualNuclei,
  progressoDaFase,
  type AchadoReal,
  type FaseVarredura,
  type Ferramenta,
} from '../models/varreduraReal.model.js';
import { msDoAmbiente } from '../utils/ambiente.js';
import { registrarAuditoria } from './auditoria.service.js';
import * as repo from '../repositories/varredura.repository.js';

// Worker da varredura web REAL (W01). Roda FORA da API (src/worker.ts, num conteiner proprio do
// perfil `varredura-real` do Compose): pega uma varredura REAL da fila, roda o OWASP ZAP
// (spider + analise passiva, o "baseline") e o Nuclei contra a URL autorizada, grava o progresso
// real a cada passo e, no fim, os achados convertidos (models/varreduraReal.model.ts).
//
// Seguro por omissao: a allowlist e conferida de novo aqui (a configuracao pode ter mudado
// desde o pedido); alvo fora dela, configuracao invalida, scanner fora do ar, tempo esgotado ou
// worker encerrado viram FALHOU com o motivo, nunca "concluida sem achados" (ausencia de dado
// nao e ausencia de risco). Um worker por ZAP: a sessao do ZAP e recriada a cada varredura.

/** Os scanners (injetaveis: os testes usam um ZAP falso em HTTP e um "nuclei" falso). */
export interface Scanners {
  zap: ClienteZap;
  nuclei: ClienteNuclei;
}
const SCANNERS_REAIS: Scanners = { zap: clienteZap, nuclei: clienteNuclei };

/** A varredura deixou de estar em andamento no banco, ou o worker esta encerrando. */
class VarreduraInterrompida extends Error {}

/** Intervalo entre as consultas ao ZAP (spider e passivo). */
function sondagemMs(): number {
  return msDoAmbiente('VARREDURA_REAL_SONDAGEM_MS', 2_000);
}
/** Gravacao do progresso no banco: no maximo uma a cada este intervalo (e sempre na troca de fase). */
const INTERVALO_GRAVACAO_MS = 1_500;

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

let encerrando = false;
/** Pedido de encerramento (SIGTERM): a varredura em curso vira FALHOU "worker encerrado". */
export function pedirEncerramento(): void {
  encerrando = true;
}
/** So para os testes: volta ao estado inicial. */
export function reiniciarEstado(): void {
  encerrando = false;
}

/** Varreduras reais sem heartbeat ha mais que o limite viram FALHOU (o worker que as tinha caiu). */
export async function recuperarAbandonadas(agora: Date = new Date()): Promise<number> {
  const limite = new Date(agora.getTime() - abandonoVarreduraMs());
  const abandonadas = await repo.listarAbandonadas(limite);
  let n = 0;
  for (const s of abandonadas) {
    const motivo = `O worker parou de responder (sem sinal desde antes de ${limite.toISOString()}); nada foi registrado.`;
    if (await repo.falharReal(s.id, motivo, agora, ETAPA_REAL.falhou)) {
      n += 1;
      await registrarAuditoria(null, 'FALHA_VARREDURA_REAL', `${s.id} no ativo ${s.assetId}: abandonada pelo worker`);
    }
  }
  return n;
}

/**
 * Processa a proxima varredura real da fila, se houver. Devolve o id processado (concluida ou
 * falhou) ou null quando a fila esta vazia. Nunca lanca por causa do scanner.
 */
export async function processarProxima(scanners: Scanners = SCANNERS_REAIS): Promise<string | null> {
  await recuperarAbandonadas();
  const scan = await repo.reivindicarReal(new Date(), ETAPA_REAL.preparando);
  if (!scan) return null;
  const inicio = Date.now();
  try {
    const { alvos, ferramentas } = validarConfiguracaoReal();
    const alvo = alvoDoHost(alvos, scan.host);
    if (!alvo) throw new FalhaScanner(`Alvo não autorizado: o host "${scan.host}" não está em VARREDURA_REAL_ALVOS. Nada foi varrido.`);
    const prazo = inicio + tempoMaximoVarreduraMs();
    const progresso = reporter(scan.id, ferramentas);
    await progresso('preparando', 0, true);

    const achados: AchadoReal[] = [];
    const resumo: string[] = [];
    let ignorados = 0;
    if (ferramentas.includes('zap')) {
      const r = await rodarZap(scanners.zap, alvo.url, scan.id, prazo, progresso);
      achados.push(...r.achados);
      ignorados += r.ignorados;
      resumo.push(`ZAP ${r.versao}: ${r.achados.length} achados de ${r.alertas} alertas`);
    }
    if (ferramentas.includes('nuclei')) {
      await progresso('nuclei', 0, true);
      const restante = prazo - Date.now();
      if (restante <= 0) throw new FalhaScanner('Tempo máximo da varredura esgotado antes do Nuclei');
      const exec = await scanners.nuclei.varrer(alvo.url, restante, (linha) => {
        const p = percentualNuclei(linha);
        if (p !== null) void progresso('nuclei', p).catch(() => undefined);
      });
      verificarEncerramento();
      const resultados = lerJsonlNuclei(exec.saida);
      const conv = achadosDoNuclei(resultados, exec.versao);
      achados.push(...conv.achados);
      ignorados += conv.ignorados;
      resumo.push(`Nuclei ${exec.versao}: ${conv.achados.length} achados de ${resultados.length} resultados`);
    }

    await progresso('gravando', 0, true);
    const concluida = await repo.concluirReal(scan.id, achados, new Date(), ETAPA_REAL.concluida);
    if (!concluida) throw new VarreduraInterrompida('a varredura não estava mais em andamento ao gravar');
    await registrarAuditoria(
      null,
      'CONCLUIR_VARREDURA_REAL',
      `${scan.id} no ativo ${scan.assetId} (${alvo.url}): ${achados.length} achados (${resumo.join('; ')}; ${ignorados} informativos ou falso positivo ignorados)`,
    );
  } catch (e) {
    const motivo =
      e instanceof FalhaScanner || e instanceof ConfiguracaoVarreduraInvalida || e instanceof VarreduraInterrompida
        ? e.message
        : 'Erro interno do worker (detalhe no log do worker).';
    if (!(e instanceof FalhaScanner) && !(e instanceof ConfiguracaoVarreduraInvalida)) console.error('[varredura-real]', scan.id, e);
    if (await repo.falharReal(scan.id, motivo, new Date(), ETAPA_REAL.falhou))
      await registrarAuditoria(null, 'FALHA_VARREDURA_REAL', `${scan.id} no ativo ${scan.assetId}: ${motivo}`.slice(0, 1000));
  }
  return scan.id;
}

function verificarEncerramento(): void {
  if (encerrando) throw new VarreduraInterrompida('O worker foi encerrado durante a varredura; nada foi registrado.');
}

type Progresso = (fase: FaseVarredura, percentual: number, forcar?: boolean) => Promise<void>;

/** Grava progresso + heartbeat (com intervalo minimo); interrompe se a varredura saiu do andamento. */
function reporter(id: string, ferramentas: Ferramenta[]): Progresso {
  let ultima = 0;
  let ultimaFase: FaseVarredura | null = null;
  return async (fase, percentual, forcar = false) => {
    verificarEncerramento();
    const agora = Date.now();
    if (!forcar && fase === ultimaFase && agora - ultima < INTERVALO_GRAVACAO_MS) return;
    ultima = agora;
    ultimaFase = fase;
    const ok = await repo.atualizarProgressoReal(id, progressoDaFase(fase, percentual, ferramentas), ETAPA_REAL[fase], new Date(agora));
    if (!ok)
      throw new VarreduraInterrompida('A varredura deixou de estar em andamento (cancelada ou dada como abandonada); nada foi registrado.');
  };
}

async function rodarZap(zap: ClienteZap, url: string, scanId: string, prazo: number, progresso: Progresso) {
  const versao = await zap.versao();
  await zap.novaSessao();
  await zap.criarContexto(`baluarte-${scanId}`, url);
  await zap.acessar(url);
  const maxMinutos = Math.max(1, Math.floor((prazo - Date.now()) / 60_000 / 2));
  const spider = await zap.iniciarSpider(url, `baluarte-${scanId}`, maxMinutos);
  await progresso('zapSpider', 0, true);
  for (;;) {
    const status = await zap.statusSpider(spider);
    await progresso('zapSpider', status);
    if (status >= 100) break;
    if (Date.now() > prazo) {
      await zap.pararSpider(spider);
      throw new FalhaScanner('Tempo máximo da varredura esgotado no spider do OWASP ZAP');
    }
    await dormir(sondagemMs());
  }
  await progresso('zapPassivo', 0, true);
  const pendentesInicio = Math.max(1, await zap.registrosPassivosPendentes());
  for (;;) {
    const pendentes = await zap.registrosPassivosPendentes();
    await progresso('zapPassivo', 100 * (1 - pendentes / pendentesInicio));
    if (pendentes <= 0) break;
    if (Date.now() > prazo) throw new FalhaScanner('Tempo máximo da varredura esgotado na análise passiva do OWASP ZAP');
    await dormir(sondagemMs());
  }
  const alertas = await zap.alertas(url);
  const conv = achadosDoZap(alertas, versao);
  return { versao, alertas: alertas.length, ...conv };
}
