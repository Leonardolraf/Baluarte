import { randomUUID } from 'node:crypto';
import { prisma } from '../config/db.js';

// Acesso ao banco dos tokens da API externa (W03). O unico lugar que fala com o Prisma para
// ApiToken e ApiTokenEvento. Os limites seguem o DT09: a vaga e reservada ANTES da operacao,
// num lote de duas instrucoes (pg_advisory_xact_lock + INSERT ... SELECT condicional), com datas
// da aplicacao em UTC e nunca now() do banco (DT10). Sem transacao interativa (connection_limit=1
// na API serverless).

// Espacos das travas consultivas (duas chaves de 32 bits, sem cruzar com as outras travas).
const TRAVA_EMISSAO = 'baluarte_token_api_emissao';
const TRAVA_USO = 'baluarte_token_api_uso';
const TRAVA_RECUSA = 'baluarte_token_api_recusa';

/**
 * Grava o token se houver menos de `maximo` ativos. A contagem e o INSERT ficam atras da mesma
 * trava, entao duas emissoes paralelas nao passam do teto. Devolve false quando o teto bateu.
 */
export async function criarSeAbaixoDoTeto(dados: {
  id: string;
  tokenHash: string;
  finalToken: string;
  descricao: string;
  escopos: string[];
  criadoPorId: string;
  criadoEm: Date;
  expiraEm: Date;
  maximo: number;
}): Promise<boolean> {
  const agora = dados.criadoEm.toISOString();
  const [, linhas] = await prisma.$transaction([
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${TRAVA_EMISSAO}), 0)`,
    prisma.$queryRaw<Array<{ id: string }>>`
      WITH ativos AS (
        SELECT count(*)::int AS n FROM "ApiToken"
         WHERE "revogadoEm" IS NULL AND "expiraEm" > ${agora}::timestamp(3)
      )
      INSERT INTO "ApiToken" ("id", "tokenHash", "finalToken", "descricao", "escopos", "criadoPorId", "criadoEm", "expiraEm")
      SELECT ${dados.id}, ${dados.tokenHash}, ${dados.finalToken}, ${dados.descricao}, ${dados.escopos}::text[],
             ${dados.criadoPorId}, ${agora}::timestamp(3), ${dados.expiraEm.toISOString()}::timestamp(3)
        FROM ativos WHERE n < ${dados.maximo}
      RETURNING "id"`,
  ]);
  return linhas.length === 1;
}

/** Pagina de tokens, mais recente primeiro, com o total (sem o hash). */
export async function listar(pagina: number, tamanho: number) {
  const [linhas, total] = await Promise.all([
    prisma.apiToken.findMany({
      orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
      skip: (pagina - 1) * tamanho,
      take: tamanho,
      select: {
        id: true,
        finalToken: true,
        descricao: true,
        escopos: true,
        criadoPorId: true,
        criadoEm: true,
        expiraEm: true,
        ultimoUsoEm: true,
        revogadoEm: true,
      },
    }),
    prisma.apiToken.count(),
  ]);
  return { linhas, total };
}

export type ResultadoRevogar = { situacao: 'ok'; descricao: string; finalToken: string } | { situacao: 'nao_encontrado' | 'ja_revogado' };

/**
 * Revoga o token (marca revogadoEm; a linha fica, como registro). Condicional: so o que ainda
 * nao foi revogado muda, entao duas revogacoes paralelas nao gravam duas vezes. A partir do
 * commit, a reserva de uso (reservarUso) nao encontra mais o token: 401 imediato.
 */
export async function revogar(id: string, autorId: string, quando: Date): Promise<ResultadoRevogar> {
  const linhas = await prisma.$queryRaw<Array<{ descricao: string; finalToken: string }>>`
    UPDATE "ApiToken" SET "revogadoEm" = ${quando.toISOString()}::timestamp(3), "revogadoPorId" = ${autorId}
     WHERE "id" = ${id} AND "revogadoEm" IS NULL
    RETURNING "descricao", "finalToken"`;
  if (linhas[0]) return { situacao: 'ok', ...linhas[0] };
  const existe = (await prisma.apiToken.count({ where: { id } })) > 0;
  return { situacao: existe ? 'ja_revogado' : 'nao_encontrado' };
}

export type ResultadoUso =
  | { situacao: 'ok'; id: string; escopos: string[]; finalToken: string }
  | { situacao: 'limite' }
  | { situacao: 'invalido' };

/**
 * Reserva uma requisicao do token ANTES da leitura (DT09). Atras da trava do token, numa
 * instrucao so: acha o token pelo hash (nao revogado, nao expirado, `id` = jti do JWT), poda os
 * eventos fora da janela, conta os da janela e grava a vaga se estiver abaixo do limite, e
 * marca o ultimo uso. Token revogado, expirado ou desconhecido: `invalido`, nada e gravado.
 */
export async function reservarUso(dados: { hash: string; jti: string; agora: Date; janelaMs: number; maximo: number }): Promise<ResultadoUso> {
  const agora = dados.agora.toISOString();
  const desde = new Date(dados.agora.getTime() - dados.janelaMs).toISOString();
  const vaga = randomUUID();
  const [, linhas] = await prisma.$transaction([
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${TRAVA_USO}), hashtext(${dados.hash}))`,
    // Instrucao separada da trava: em READ COMMITTED ela le o que foi gravado ate a trava sair.
    prisma.$queryRaw<Array<{ id: string; escopos: string[]; finalToken: string; anteriores: number; vaga: string | null }>>`
      WITH tok AS (
        SELECT "id", "escopos", "finalToken" FROM "ApiToken"
         WHERE "tokenHash" = ${dados.hash} AND "id" = ${dados.jti}
           AND "revogadoEm" IS NULL AND "expiraEm" > ${agora}::timestamp(3)
      ), chave AS (
        SELECT 'uso:' || tok."id" AS valor FROM tok
      ), poda AS (
        DELETE FROM "ApiTokenEvento" WHERE "criadoEm" < ${desde}::timestamp(3)
      ), atual AS (
        SELECT count(*)::int AS anteriores FROM "ApiTokenEvento" e, chave
         WHERE e."chave" = chave.valor AND e."criadoEm" >= ${desde}::timestamp(3)
      ), nova AS (
        INSERT INTO "ApiTokenEvento" ("id", "chave", "criadoEm")
        SELECT ${vaga}, chave.valor, ${agora}::timestamp(3) FROM chave, atual WHERE atual.anteriores < ${dados.maximo}
        RETURNING "id"
      ), uso AS (
        UPDATE "ApiToken" SET "ultimoUsoEm" = ${agora}::timestamp(3)
         WHERE "id" = (SELECT "id" FROM tok) AND EXISTS (SELECT 1 FROM nova)
      )
      SELECT tok."id", tok."escopos", tok."finalToken", atual.anteriores, (SELECT "id" FROM nova) AS vaga
        FROM tok, atual`,
  ]);
  const l = linhas[0];
  if (!l) return { situacao: 'invalido' };
  if (!l.vaga) return { situacao: 'limite' };
  return { situacao: 'ok', id: l.id, escopos: l.escopos, finalToken: l.finalToken };
}

/**
 * Reserva o registro de uma recusa (401) na auditoria, por IP: abaixo do teto da janela grava a
 * vaga e devolve true (a recusa vai para a trilha); acima, false (a recusa segue 401, sem registro).
 */
export async function reservarRecusa(dados: { ip: string; agora: Date; janelaMs: number; maximo: number }): Promise<boolean> {
  const chave = `recusa:${dados.ip}`.slice(0, 120);
  const agora = dados.agora.toISOString();
  const desde = new Date(dados.agora.getTime() - dados.janelaMs).toISOString();
  const vaga = randomUUID();
  const [, linhas] = await prisma.$transaction([
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${TRAVA_RECUSA}), hashtext(${chave}))`,
    prisma.$queryRaw<Array<{ vaga: string | null }>>`
      WITH atual AS (
        SELECT count(*)::int AS anteriores FROM "ApiTokenEvento"
         WHERE "chave" = ${chave} AND "criadoEm" >= ${desde}::timestamp(3)
      ), nova AS (
        INSERT INTO "ApiTokenEvento" ("id", "chave", "criadoEm")
        SELECT ${vaga}, ${chave}, ${agora}::timestamp(3) FROM atual WHERE anteriores < ${dados.maximo}
        RETURNING "id"
      )
      SELECT (SELECT "id" FROM nova) AS vaga`,
  ]);
  return linhas[0]?.vaga != null;
}
