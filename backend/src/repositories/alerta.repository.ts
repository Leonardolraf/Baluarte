import { randomUUID } from 'node:crypto';
import { prisma } from '../config/db.js';
import { OPERADORES } from '../models/dominio.model.js';
import type { TipoEventoAlerta } from '../models/alerta.model.js';
import { Prisma } from '@prisma/client';

// Repository dos alertas automaticos (W04): regras, disparos e a fila de envio por e-mail.
// Datas sempre da aplicacao em UTC (texto ISO -> timestamp(3), como o Prisma grava), nunca
// now() do banco (licao do DT10).

const ts = (d: Date) => d.toISOString();

// ---- Regras ------------------------------------------------------------------------

/**
 * Cria a regra so se o usuario tem menos de `maximo` regras. Mesmo lote do DT09: trava por
 * usuario e depois um INSERT ... SELECT condicional, para rajada paralela nao passar do teto.
 * Devolve o id criado ou null (teto atingido).
 */
export async function criarRegra(
  usuarioId: string,
  dados: { nome: string; tipoEvento: TipoEventoAlerta; limiar: number | null },
  agora: Date,
  maximo: number,
): Promise<string | null> {
  const id = randomUUID();
  const [, linhas] = await prisma.$transaction([
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('alerta:regra'), hashtext(${usuarioId}))`,
    prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "AlertRule" ("id", "usuarioId", "nome", "tipoEvento", "limiar", "canal", "ativo", "criadoEm")
      SELECT ${id}, ${usuarioId}, ${dados.nome}, ${dados.tipoEvento}, ${dados.limiar}::double precision, 'EMAIL', true, ${ts(agora)}::timestamp(3)
       WHERE (SELECT count(*) FROM "AlertRule" WHERE "usuarioId" = ${usuarioId}) < ${maximo}
      RETURNING "id"`,
  ]);
  return linhas[0]?.id ?? null;
}

const COM_CONTAGEM = {
  _count: { select: { disparos: true } },
  disparos: { select: { criadoEm: true }, orderBy: { criadoEm: 'desc' }, take: 1 },
} satisfies Prisma.AlertRuleInclude;

export type RegraComContagem = Prisma.AlertRuleGetPayload<{ include: typeof COM_CONTAGEM }>;

export function listarRegras(usuarioId: string): Promise<RegraComContagem[]> {
  return prisma.alertRule.findMany({ where: { usuarioId }, include: COM_CONTAGEM, orderBy: [{ criadoEm: 'desc' }, { id: 'asc' }] });
}

/** A regra so existe para o dono: regra de outra pessoa e o mesmo 404 que inexistente. */
export function buscarRegra(id: string, usuarioId: string): Promise<RegraComContagem | null> {
  return prisma.alertRule.findFirst({ where: { id, usuarioId }, include: COM_CONTAGEM });
}

export function alterarAtivo(id: string, ativo: boolean) {
  return prisma.alertRule.update({ where: { id }, data: { ativo } });
}

export function excluirRegra(id: string) {
  return prisma.alertRule.delete({ where: { id } });
}

// ---- Avaliacao (gera disparos) -----------------------------------------------------

export interface ParametrosAvaliacao {
  agora: Date;
  /** Nada mais velho que isto e olhado (custo limitado; o que e mais velho ja foi avaliado). */
  desde: Date;
  /** Contato mais recente que ainda deixa a estacao offline (agora - janela). */
  limiteOffline: Date;
  janelaOfflineS: number;
}

/**
 * Grava os disparos que as regras ativas pedem, um INSERT ... SELECT por tipo, com
 * ON CONFLICT DO NOTHING em (regraId, chave): o mesmo evento nunca dispara de novo a mesma
 * regra, e duas avaliacoes simultaneas nao duplicam. So eventos nascidos depois da regra.
 * Devolve quantos disparos novos nasceram.
 */
export async function gerarDisparos(p: ParametrosAvaliacao): Promise<number> {
  const agora = ts(p.agora);
  const desde = ts(p.desde);
  const [cvss, taxa, arquivo, ameacaEstacao, estacao] = await Promise.all([
    // Achado novo (varredura simulada ou cruzamento da estacao) com nota >= limiar, ainda aberto.
    prisma.$executeRaw`
      INSERT INTO "AlertFiring" ("id", "regraId", "chave", "titulo", "link", "criadoEm")
      SELECT gen_random_uuid()::text, r."id", 'achado:' || f."id",
             left(format('CVSS %s: %s (ativo %s, %s)', to_char(f."cvss", 'FM90.0'), f."descricao", a."nome", a."host"), 300),
             '/vulnerabilities/' || f."id", ${agora}::timestamp(3)
        FROM "AlertRule" r
        JOIN "Finding" f ON f."cvss" >= r."limiar" AND f."criadoEm" >= r."criadoEm" AND f."criadoEm" >= ${desde}::timestamp(3)
        JOIN "Scan" s ON s."id" = f."scanId"
        JOIN "Asset" a ON a."id" = s."assetId"
       WHERE r."ativo" AND r."tipoEvento" = 'CVSS_MINIMO' AND f."status" NOT IN ('Resolvida', 'Risco aceito')
      ON CONFLICT ("regraId", "chave") DO NOTHING`,
    // Campanha com taxa de clique >= limiar %, com clique depois da criacao da regra. Um disparo
    // por campanha (a taxa so sobe; cair e voltar nao dispara de novo).
    prisma.$executeRaw`
      INSERT INTO "AlertFiring" ("id", "regraId", "chave", "titulo", "link", "criadoEm")
      SELECT gen_random_uuid()::text, r."id", 'campanha:' || c."id",
             left(format('Taxa de clique de %s%% na campanha %s (%s de %s destinatários)',
                         round(t.clicados * 100.0 / t.enviados), c."nome", t.clicados, t.enviados), 300),
             '/campaigns/' || c."id", ${agora}::timestamp(3)
        FROM (SELECT e."campaignId",
                     count(*) FILTER (WHERE e."enviadoEm" IS NOT NULL) AS enviados,
                     count(*) FILTER (WHERE e."enviadoEm" IS NOT NULL AND e."clicadoEm" IS NOT NULL) AS clicados,
                     max(e."clicadoEm") AS ultimo
                FROM "CampaignEvent" e
               GROUP BY e."campaignId"
              HAVING max(e."clicadoEm") >= ${desde}::timestamp(3)) t
        JOIN "Campaign" c ON c."id" = t."campaignId"
        JOIN "AlertRule" r ON r."ativo" AND r."tipoEvento" = 'TAXA_CLIQUE'
       WHERE t.enviados > 0 AND t.clicados * 100.0 >= r."limiar" * t.enviados AND t.ultimo >= r."criadoEm"
      ON CONFLICT ("regraId", "chave") DO NOTHING`,
    // Arquivo com AMEACA do ClamAV (a regra do B17): um disparo por SHA-256. So o nome da
    // ameaca vai no texto: nem o nome do arquivo nem quem enviou.
    prisma.$executeRaw`
      INSERT INTO "AlertFiring" ("id", "regraId", "chave", "titulo", "link", "criadoEm")
      SELECT DISTINCT ON (r."id", f."sha256")
             gen_random_uuid()::text, r."id", 'arquivo:' || f."sha256",
             left(format('Arquivo malicioso detectado: %s', coalesce(f."ameaca", 'ameaça sem nome')), 300),
             '/files', ${agora}::timestamp(3)
        FROM "AlertRule" r
        JOIN "FileScan" f ON f."resultado" = 'AMEACA' AND f."criadoEm" >= r."criadoEm" AND f."criadoEm" >= ${desde}::timestamp(3)
       WHERE r."ativo" AND r."tipoEvento" = 'ARQUIVO_MALICIOSO'
       ORDER BY r."id", f."sha256", f."criadoEm"
      ON CONFLICT ("regraId", "chave") DO NOTHING`,
    // Malware na estacao (W02, WorkstationThreat): uma vez por deteccao ainda presente. O caminho
    // fica de fora (pode ter o nome da pessoa: C:\Users\<nome>\...); vai so a regra que casou.
    prisma.$executeRaw`
      INSERT INTO "AlertFiring" ("id", "regraId", "chave", "titulo", "link", "criadoEm")
      SELECT gen_random_uuid()::text, r."id", 'ameaca-estacao:' || t."id",
             left(format('Arquivo malicioso detectado na estação %s: %s', a."nome", t."regras"), 300),
             '/stations/' || w."id", ${agora}::timestamp(3)
        FROM "AlertRule" r
        JOIN "WorkstationThreat" t ON t."removidaEm" IS NULL AND t."detectadaEm" >= r."criadoEm" AND t."detectadaEm" >= ${desde}::timestamp(3)
        JOIN "Workstation" w ON w."id" = t."workstationId"
        JOIN "Asset" a ON a."id" = w."assetId"
       WHERE r."ativo" AND r."tipoEvento" = 'ARQUIVO_MALICIOSO'
      ON CONFLICT ("regraId", "chave") DO NOTHING`,
    // Estacao (ativo Ativo) que passou da janela de offline do painel (B13). A chave leva o ultimo
    // contato: cada queda dispara uma vez; voltar e cair de novo dispara outra. Queda que comecou
    // antes da regra existir nao dispara.
    prisma.$executeRaw`
      INSERT INTO "AlertFiring" ("id", "regraId", "chave", "titulo", "link", "criadoEm")
      SELECT gen_random_uuid()::text, r."id",
             'estacao:' || w."id" || ':' || (extract(epoch FROM w."vistaEm") * 1000)::bigint,
             left(format('Estação offline: %s (%s)', a."nome", a."host"), 300),
             '/stations/' || w."id", ${agora}::timestamp(3)
        FROM "AlertRule" r
        JOIN "Workstation" w ON w."vistaEm" < ${ts(p.limiteOffline)}::timestamp(3)
                            AND w."vistaEm" + make_interval(secs => ${p.janelaOfflineS}::double precision) >= r."criadoEm"
        JOIN "Asset" a ON a."id" = w."assetId" AND a."status" = 'Ativo'
       WHERE r."ativo" AND r."tipoEvento" = 'ESTACAO_OFFLINE'
      ON CONFLICT ("regraId", "chave") DO NOTHING`,
  ]);
  return cvss + taxa + arquivo + ameacaEstacao + estacao;
}

// ---- Fila de envio -----------------------------------------------------------------

/**
 * Pendente que nao deve virar e-mail: dono desligou "Alertas por e-mail", deixou de ser
 * operador, foi inativado ou pausou a regra. Vira DISPENSADO (o sino continua mostrando),
 * para nao acumular e sair tudo de uma vez quando religar.
 */
export function dispensarInelegiveis(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "AlertFiring" d SET "envio" = 'DISPENSADO'
      FROM "AlertRule" r
      JOIN "User" u ON u."id" = r."usuarioId"
      LEFT JOIN "NotificationPreference" p ON p."userId" = u."id"
     WHERE d."regraId" = r."id" AND d."envio" = 'PENDENTE'
       AND (NOT r."ativo" OR u."status" <> 'Ativo' OR u."perfil" NOT IN (${Prisma.join(OPERADORES)})
            OR coalesce(p."alertasEmail", true) = false)`;
}

export function usuariosComPendentes(): Promise<Array<{ id: string; nome: string; email: string }>> {
  return prisma.$queryRaw`
    SELECT DISTINCT u."id", u."nome", u."email"::text AS "email"
      FROM "AlertFiring" d
      JOIN "AlertRule" r ON r."id" = d."regraId"
      JOIN "User" u ON u."id" = r."usuarioId"
     WHERE d."envio" = 'PENDENTE'
     ORDER BY u."id"`;
}

export interface ItemReivindicado {
  id: string;
  titulo: string;
  link: string;
  nomeAlerta: string;
}

/**
 * Reivindica os pendentes do usuario para UM e-mail, se nenhuma tentativa dele caiu dentro da
 * janela (`limiteJanela`). Trava por usuario: duas avaliacoes ao mesmo tempo nunca mandam dois
 * resumos nem o mesmo disparo duas vezes. A tentativa ja conta aqui: se o processo morrer antes
 * do envio (funcao serverless congelada), o disparo volta a sair depois da janela.
 */
export async function reivindicar(usuarioId: string, agora: Date, limiteJanela: Date, maximo: number): Promise<ItemReivindicado[]> {
  const [, linhas] = await prisma.$transaction([
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('alerta:envio'), hashtext(${usuarioId}))`,
    prisma.$queryRaw<ItemReivindicado[]>`
      UPDATE "AlertFiring" d
         SET "tentativas" = d."tentativas" + 1, "tentadoEm" = ${ts(agora)}::timestamp(3)
        FROM "AlertRule" r
       WHERE r."id" = d."regraId"
         AND d."id" IN (SELECT d2."id" FROM "AlertFiring" d2 JOIN "AlertRule" r2 ON r2."id" = d2."regraId"
                         WHERE r2."usuarioId" = ${usuarioId} AND d2."envio" = 'PENDENTE'
                         ORDER BY d2."criadoEm", d2."id" LIMIT ${maximo})
         AND NOT EXISTS (SELECT 1 FROM "AlertFiring" x JOIN "AlertRule" y ON y."id" = x."regraId"
                          WHERE y."usuarioId" = ${usuarioId} AND x."tentadoEm" > ${ts(limiteJanela)}::timestamp(3))
      RETURNING d."id", d."titulo", d."link", r."nome" AS "nomeAlerta"`,
  ]);
  return linhas;
}

export function marcarEnviados(ids: string[], agora: Date) {
  return prisma.alertFiring.updateMany({ where: { id: { in: ids } }, data: { envio: 'ENVIADO', enviadoEm: agora } });
}

/** Falha: volta a PENDENTE (nova tentativa depois da janela) ou desiste em FALHOU. */
export function marcarFalha(ids: string[], maxTentativas: number): Promise<number> {
  if (!ids.length) return Promise.resolve(0);
  return prisma.$executeRaw`
    UPDATE "AlertFiring" SET "envio" = CASE WHEN "tentativas" >= ${maxTentativas} THEN 'FALHOU' ELSE 'PENDENTE' END
     WHERE "id" IN (${Prisma.join(ids)})`;
}

// ---- Sino --------------------------------------------------------------------------

export function listarDisparos(usuarioId: string, quantos: number) {
  return prisma.alertFiring.findMany({
    where: { regra: { usuarioId } },
    include: { regra: { select: { nome: true, tipoEvento: true } } },
    orderBy: [{ criadoEm: 'desc' }, { id: 'asc' }],
    take: quantos,
  });
}

export function contarNaoLidos(usuarioId: string): Promise<number> {
  return prisma.alertFiring.count({ where: { regra: { usuarioId }, lidoEm: null } });
}

export async function marcarLidos(usuarioId: string, agora: Date): Promise<number> {
  const r = await prisma.alertFiring.updateMany({ where: { regra: { usuarioId }, lidoEm: null }, data: { lidoEm: agora } });
  return r.count;
}
