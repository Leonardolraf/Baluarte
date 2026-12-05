import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { registrarCriacaoDosAchados } from './vulnerabilidade.repository.js';
import type { ModoVarredura } from '../models/varreduraReal.model.js';
import { STATUS_VARREDURA_EM_CURSO } from '../models/dominio.model.js';

/**
 * Filtro das varreduras em curso (fila ou andamento): as unicas que ocupam o ativo (RN-003) e que
 * ainda mudam. Concluida, falha (W01) e cancelada (W09) liberam o ativo e nunca voltam a andar.
 */
const EM_CURSO = { in: [...STATUS_VARREDURA_EM_CURSO] };

/**
 * Cria a varredura em fila, se o ativo nao tiver outra em curso (RN-003). A linha do ativo
 * e travada: duas criacoes simultaneas no mesmo ativo ficam em fila aqui. Devolve null se
 * ja existe varredura em curso.
 */
export function criarSeLivre(assetId: string, modo: ModoVarredura = 'SIMULADO', etapaFila?: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ${assetId} FOR UPDATE`;
    const emCurso = await tx.scan.findFirst({ where: { assetId, status: EM_CURSO } });
    if (emCurso) return null;
    // Os achados so nascem na conclusao: na simulada, pela leitura (cicloVarredura.service.ts);
    // na real, pelo worker (varreduraReal.service.ts), que tambem grava progresso e etapa.
    if (modo === 'REAL') return tx.scan.create({ data: { assetId, status: 'EM_FILA', modo, progresso: 0, etapa: etapaFila } });
    return tx.scan.create({ data: { assetId, status: 'EM_FILA' } });
  });
}

const COM_ATIVO_E_ACHADOS = { asset: true, _count: { select: { findings: true } } } as const;

export function listar() {
  return prisma.scan.findMany({ include: COM_ATIVO_E_ACHADOS, orderBy: { criadoEm: 'desc' } });
}

/** Uma varredura, no mesmo formato da lista (ativo e contagem de achados). */
export function buscar(id: string) {
  return prisma.scan.findUnique({ where: { id }, include: COM_ATIVO_E_ACHADOS });
}

/** Fila -> andamento: varreduras criadas entre os dois limites (nem na fila, nem vencidas). */
export function iniciarAndamento(limiteFila: Date, limiteConclusao: Date) {
  return prisma.scan.updateMany({
    where: { modo: 'SIMULADO', status: 'EM_FILA', criadoEm: { lte: limiteFila, gt: limiteConclusao } },
    data: { status: 'EM_ANDAMENTO' },
  });
}

/**
 * Varreduras SIMULADAS em curso que ja passaram da duracao total (a real e do worker; a cancelada,
 * W09, nunca conclui).
 */
export function listarVencidas(limiteConclusao: Date) {
  return prisma.scan.findMany({
    where: { modo: 'SIMULADO', status: EM_CURSO, criadoEm: { lte: limiteConclusao } },
    select: { id: true, criadoEm: true },
  });
}

/**
 * Conclui a varredura e grava os achados numa transacao. So uma leitura concorrente vence
 * a troca de status; a outra recebe count 0 e sai sem sortear achados. O UPDATE trava a linha:
 * se um cancelamento (W09) gravou antes, o Postgres reavalia o WHERE depois da trava, a varredura
 * ja esta CANCELADA e a conclusao sai com count 0, sem achado.
 */
export function concluirComAchados(scanId: string, concluidoEm: Date, gerarAchados: () => Prisma.FindingCreateManyInput[]) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.scan.updateMany({
      where: { id: scanId, modo: 'SIMULADO', status: EM_CURSO },
      data: { status: 'CONCLUIDA', concluidoEm },
    });
    if (count === 0) return;
    // Varredura criada antes desta regra ja nasceu com achados: nao duplica.
    if ((await tx.finding.count({ where: { scanId } })) > 0) return;
    await tx.finding.createMany({ data: gerarAchados() });
    // B25b: o evento de criacao de cada achado entra na mesma transacao.
    await registrarCriacaoDosAchados(tx, scanId);
  });
}

// ---- Modo real (W01): so o worker chama ------------------------------------------------------
//
// Datas da aplicacao em UTC, nunca now() do banco (DT10): o heartbeat e o abandono comparam
// instantes do mesmo relogio.

/**
 * Pega a proxima varredura real da fila e a passa para EM_ANDAMENTO numa instrucao so. FOR UPDATE
 * SKIP LOCKED: dois workers nunca pegam a mesma. Devolve o id, o ativo e o host, ou null.
 */
export async function reivindicarReal(agora: Date, etapa: string) {
  const linhas = await prisma.$queryRaw<Array<{ id: string; assetId: string; host: string }>>`
    WITH proxima AS (
      SELECT s.id FROM "Scan" s
       WHERE s.modo = 'REAL' AND s.status = 'EM_FILA'
       ORDER BY s."criadoEm", s.id
       FOR UPDATE SKIP LOCKED
       LIMIT 1
    )
    UPDATE "Scan" s
       SET status = 'EM_ANDAMENTO', progresso = 1, etapa = ${etapa}, "iniciadoEm" = ${agora}, "atualizadoEm" = ${agora}
      FROM proxima, "Asset" a
     WHERE s.id = proxima.id AND a.id = s."assetId"
    RETURNING s.id, s."assetId", a.host`;
  return linhas[0] ?? null;
}

/**
 * Progresso e heartbeat. Devolve false se a varredura nao esta mais em andamento (foi dada como
 * abandonada ou falhou): o worker para.
 */
export async function atualizarProgressoReal(id: string, progresso: number, etapa: string, agora: Date): Promise<boolean> {
  const { count } = await prisma.scan.updateMany({
    where: { id, modo: 'REAL', status: 'EM_ANDAMENTO' },
    data: { progresso, etapa, atualizadoEm: agora },
  });
  return count === 1;
}

/** Conclui a varredura real com os achados, numa transacao (com o evento de criacao, B25b). */
export function concluirReal(id: string, achados: Omit<Prisma.FindingCreateManyInput, 'scanId'>[], agora: Date, etapa: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.scan.updateMany({
      where: { id, modo: 'REAL', status: 'EM_ANDAMENTO' },
      data: { status: 'CONCLUIDA', progresso: 100, etapa, concluidoEm: agora, atualizadoEm: agora },
    });
    if (count === 0) return false;
    if (achados.length) {
      await tx.finding.createMany({ data: achados.map((a) => ({ ...a, scanId: id, criadoEm: agora })) });
      await registrarCriacaoDosAchados(tx, id);
    }
    return true;
  });
}

/** Marca a varredura real como FALHOU (da fila ou do andamento), com o motivo. Sem achado. */
export async function falharReal(id: string, erro: string, agora: Date, etapa: string): Promise<boolean> {
  const { count } = await prisma.scan.updateMany({
    where: { id, modo: 'REAL', status: { in: ['EM_FILA', 'EM_ANDAMENTO'] } },
    data: { status: 'FALHOU', erro: erro.slice(0, 1000) || 'Falha sem detalhe', etapa, concluidoEm: agora, atualizadoEm: agora },
  });
  return count === 1;
}

/** Varreduras reais em andamento sem heartbeat desde `limite`: o worker que as tinha parou. */
export function listarAbandonadas(limite: Date) {
  return prisma.scan.findMany({
    where: { modo: 'REAL', status: 'EM_ANDAMENTO', OR: [{ atualizadoEm: { lt: limite } }, { atualizadoEm: null }] },
    select: { id: true, assetId: true },
  });
}

export type ResultadoCancelamento =
  | { resultado: 'NAO_ENCONTRADA' }
  | { resultado: 'JA_CONCLUIDA' }
  | { resultado: 'JA_FALHOU' }
  | { resultado: 'JA_CANCELADA' }
  /** Simulada em curso no banco, mas o tempo ja a concluiu (ninguem leu ainda): quem chega primeiro e a conclusao. */
  | { resultado: 'VENCIDA' }
  | { resultado: 'CANCELADA'; statusAnterior: string; canceladoEm: Date };

/**
 * Cancela a varredura em curso (W09), simulada ou real. A linha e travada (`FOR UPDATE`) e SO
 * DEPOIS o relogio do banco e lido, numa instrucao propria (DT10: lido antes, um cancelamento que
 * esperou a trava gravaria um instante velho e cancelaria a varredura que o tempo ja tinha
 * concluido). Ganha quem grava primeiro: a conclusao na leitura (concluirComAchados) e o worker
 * real (atualizarProgressoReal, concluirReal, falharReal) so mudam varredura em curso, entao
 * depois do cancelamento saem com count 0, sem achado, e o worker para. `duracaoMs` vem do ciclo
 * simulado (cicloVarredura.service.ts), para o repository nao saber dele.
 */
export function cancelar(scanId: string, duracaoMs: number): Promise<ResultadoCancelamento> {
  return prisma.$transaction(async (tx): Promise<ResultadoCancelamento> => {
    const [linha] = await tx.$queryRaw<Array<{ status: string; modo: string; criadoEm: Date }>>`
      SELECT "status", "modo", "criadoEm" FROM "Scan" WHERE "id" = ${scanId} FOR UPDATE`;
    if (!linha) return { resultado: 'NAO_ENCONTRADA' };
    if (linha.status === 'CONCLUIDA') return { resultado: 'JA_CONCLUIDA' };
    if (linha.status === 'FALHOU') return { resultado: 'JA_FALHOU' };
    if (linha.status === 'CANCELADA') return { resultado: 'JA_CANCELADA' };
    // Relogio lido com a linha ja travada, em UTC (as colunas sao TIMESTAMP sem fuso, em UTC).
    const [{ agora }] = await tx.$queryRaw<Array<{ agora: Date }>>`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "agora"`;
    // So a simulada conclui pelo tempo; a real conclui quando o worker grava.
    if (linha.modo === 'SIMULADO' && agora.getTime() - linha.criadoEm.getTime() >= duracaoMs) return { resultado: 'VENCIDA' };
    await tx.scan.update({ where: { id: scanId }, data: { status: 'CANCELADA', canceladoEm: agora } });
    return { resultado: 'CANCELADA', statusAnterior: linha.status, canceladoEm: agora };
  });
}
