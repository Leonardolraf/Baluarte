import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { STATUS_FINDING_ENCERRADO } from '../models/dominio.model.js';
import { MAX_AMEACAS_DETALHE, type EstacaoComContagem, type EstacaoComInventario } from '../models/estacao.model.js';
import { registrarCriacaoDosAchados } from './vulnerabilidade.repository.js';

// Acesso ao banco das estacoes: leitura do painel (B13) das tabelas que o agente osquery
// preenche (Workstation, WorkstationSoftware, WorkstationPort) e as escritas do cruzamento
// com as bases de vulnerabilidades (B14: achados da estacao e verificadaEm).

/** Todas as estacoes, com o ativo e a quantidade de programas e portas, por nome. */
export function listar(): Promise<EstacaoComContagem[]> {
  return prisma.workstation.findMany({
    include: { asset: true, _count: { select: { programas: true, portas: true, ameacas: { where: { removidaEm: null } } } } },
    orderBy: [{ asset: { nome: 'asc' } }, { id: 'asc' }],
  });
}

/** Uma estacao com o inventario mais recente (programas por nome, portas por numero). */
export function buscarComInventario(id: string): Promise<EstacaoComInventario | null> {
  return prisma.workstation.findUnique({
    where: { id },
    include: {
      asset: true,
      programas: { orderBy: [{ nome: 'asc' }, { versao: 'asc' }, { fonte: 'asc' }] },
      portas: { orderBy: [{ porta: 'asc' }, { protocolo: 'asc' }, { endereco: 'asc' }] },
      // W02: as ativas primeiro, depois a mais recente; teto para a tela nao crescer sem fim.
      ameacas: {
        orderBy: [{ removidaEm: { sort: 'desc', nulls: 'first' } }, { vistaEm: 'desc' }, { id: 'asc' }],
        take: MAX_AMEACAS_DETALHE,
      },
    },
  });
}

/** W02: deteccoes de malware da estacao, todas e as ainda presentes na ultima coleta. */
export async function contarAmeacas(workstationId: string): Promise<{ total: number; ativas: number }> {
  const [total, ativas] = await Promise.all([
    prisma.workstationThreat.count({ where: { workstationId } }),
    prisma.workstationThreat.count({ where: { workstationId, removidaEm: null } }),
  ]);
  return { total, ativas };
}

/** Achados da estacao (B14): total e os ainda em aberto (fora "Resolvida" e "Risco aceito"). */
export async function contarAchados(workstationId: string): Promise<{ total: number; abertos: number }> {
  const [total, abertos] = await Promise.all([
    prisma.finding.count({ where: { workstationId } }),
    prisma.finding.count({ where: { workstationId, status: { notIn: STATUS_FINDING_ENCERRADO } } }),
  ]);
  return { total, abertos };
}

/**
 * DT37: achados por estacao inscrita (total e abertos), numa consulta por contagem. Estacao sem
 * achado nao aparece no mapa (o service completa com zero).
 */
export async function achadosPorEstacao(): Promise<Map<string, { total: number; abertos: number }>> {
  const [todos, abertos] = await Promise.all([
    prisma.finding.groupBy({ by: ['workstationId'], where: { workstationId: { not: null } }, _count: { _all: true } }),
    prisma.finding.groupBy({
      by: ['workstationId'],
      where: { workstationId: { not: null }, status: { notIn: STATUS_FINDING_ENCERRADO } },
      _count: { _all: true },
    }),
  ]);
  const mapa = new Map<string, { total: number; abertos: number }>();
  for (const g of todos) mapa.set(g.workstationId!, { total: g._count._all, abertos: 0 });
  for (const g of abertos) mapa.get(g.workstationId!)!.abertos = g._count._all;
  return mapa;
}

/**
 * DT37: achados de estacao removida (de estacao, B14, com workstationId NULL), agrupados pela
 * estacao gravada na exclusao (nome e host). Total, abertos e o instante da remocao (o mais recente
 * do grupo; null nos orfaos anteriores ao DT37, cuja data ninguem registrou).
 */
export async function achadosDeEstacoesRemovidas() {
  const ORFAO: Prisma.FindingWhereInput = { workstationId: null, baseVulnerabilidade: { not: null } };
  const por = ['estacaoRemovidaNome', 'estacaoRemovidaHost'] as const;
  const [todos, abertos] = await Promise.all([
    prisma.finding.groupBy({ by: [...por], where: ORFAO, _count: { _all: true }, _max: { estacaoRemovidaEm: true } }),
    prisma.finding.groupBy({
      by: [...por],
      where: { ...ORFAO, status: { notIn: STATUS_FINDING_ENCERRADO } },
      _count: { _all: true },
    }),
  ]);
  const chave = (g: { estacaoRemovidaNome: string | null; estacaoRemovidaHost: string | null }) =>
    `${g.estacaoRemovidaNome ?? ''}\u0001${g.estacaoRemovidaHost ?? ''}`;
  const abertosPor = new Map(abertos.map((g) => [chave(g), g._count._all]));
  return todos.map((g) => ({
    nome: g.estacaoRemovidaNome,
    host: g.estacaoRemovidaHost,
    removidaEm: g._max.estacaoRemovidaEm,
    total: g._count._all,
    abertos: abertosPor.get(chave(g)) ?? 0,
  }));
}

// ---- Cruzamento com as bases de vulnerabilidades (B14) ------------------------------

/** Estacao (pelo id dela ou do ativo dela) com o ativo e o inventario de programas. */
export function buscarParaVerificacao(id: string) {
  return prisma.workstation.findFirst({
    where: { OR: [{ id }, { assetId: id }] },
    include: { asset: true, programas: { orderBy: [{ fonte: 'asc' }, { nome: 'asc' }] } },
  });
}

/** Pares CVE + programa que ja viraram achado nesta estacao (em qualquer verificacao). */
export async function achadosExistentes(workstationId: string): Promise<Set<string>> {
  const linhas = await prisma.finding.findMany({ where: { workstationId }, select: { cve: true, programa: true } });
  return new Set(linhas.map((l) => `${l.cve}\u0001${l.programa}`));
}

class NadaNovo extends Error {}

/**
 * Limites da transacao dos achados da estacao (DT17). O padrao do Prisma (5 s) estourava com o
 * banco remoto: a VM no Brasil e o Supabase nos EUA, centenas de achados com remediacao em JSON e
 * o evento de historico de cada um. Estourado, o Prisma desfaz tudo e a verificacao nao conclui.
 */
const TRANSACAO_ACHADOS = { maxWait: 10_000, timeout: 60_000 };

/**
 * Grava os achados novos numa varredura propria (a "verificacao do inventario"), ja concluida,
 * no ativo da estacao. A unicidade workstationId + cve + programa descarta o que outra
 * verificacao simultanea ja gravou; se nada sobrar, a varredura vazia e desfeita (rollback).
 * Cada achado novo ganha o evento de criacao do historico de status (B25b) na mesma transacao.
 */
export async function registrarAchados(
  assetId: string,
  workstationId: string,
  achados: Omit<Prisma.FindingCreateManyInput, 'scanId' | 'workstationId'>[],
): Promise<{ scanId: string | null; criados: number }> {
  if (!achados.length) return { scanId: null, criados: 0 };
  try {
    return await prisma.$transaction(async (tx) => {
      const agora = new Date();
      const scan = await tx.scan.create({ data: { assetId, status: 'CONCLUIDA', criadoEm: agora, concluidoEm: agora } });
      const { count } = await tx.finding.createMany({
        data: achados.map((a) => ({ ...a, scanId: scan.id, workstationId, criadoEm: agora })),
        skipDuplicates: true,
      });
      if (count === 0) throw new NadaNovo();
      // B25b: o evento de criacao dos achados novos (a varredura acabou de nascer) na mesma transacao.
      await registrarCriacaoDosAchados(tx, scan.id);
      return { scanId: scan.id, criados: count };
    }, TRANSACAO_ACHADOS);
  } catch (e) {
    if (e instanceof NadaNovo) return { scanId: null, criados: 0 };
    throw e;
  }
}

export function marcarVerificada(id: string, verificadaEm: Date) {
  return prisma.workstation.update({ where: { id }, data: { verificadaEm } });
}

// ---- B36: fechar o que nao aparece mais -------------------------------------------

/** Achados da estacao ainda em aberto (fora de "Resolvida" e "Risco aceito"), com o par CVE + programa. */
export function achadosAbertos(workstationId: string) {
  return prisma.finding.findMany({
    where: { workstationId, status: { notIn: [...STATUS_FINDING_ENCERRADO] } },
    select: { id: true, cve: true, programa: true },
  });
}

/**
 * B36: passa para "Resolvida" os achados indicados, numa instrucao so, com o evento do historico
 * (B25b) sem usuario e o instante lido ja com as linhas travadas (como alterarStatus). Achado que
 * mudou para "Resolvida" ou "Risco aceito" no meio do caminho fica como esta. Devolve os fechados.
 */
export async function resolverAchados(ids: string[]): Promise<{ id: string; cve: string | null; programa: string | null }[]> {
  if (!ids.length) return [];
  return prisma.$queryRaw<{ id: string; cve: string | null; programa: string | null }[]>`
    WITH alvo AS (
      SELECT "id", "status" FROM "Finding"
       WHERE "id" = ANY(${ids}::text[]) AND "status" NOT IN ('Resolvida', 'Risco aceito')
       FOR UPDATE
    ), mudou AS (
      UPDATE "Finding" AS f SET "status" = 'Resolvida'
        FROM alvo WHERE f."id" = alvo."id"
      RETURNING f."id", f."cve", f."programa", alvo."status" AS anterior
    ), evento AS (
      INSERT INTO "FindingStatusChange" ("findingId", "de", "para", "usuarioId", "registradaEm")
      SELECT "id", anterior, 'Resolvida', NULL, (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3) FROM mudou
    )
    SELECT "id", "cve", "programa" FROM mudou`;
}
