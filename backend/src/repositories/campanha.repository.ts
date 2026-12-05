import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { reservaValidaDesde } from './analiseArquivo.repository.js';
import { SO_INTERNOS } from './usuario.repository.js';

/** Usuarios internos pelos e-mails (citext: ignora maiusculas). Conta Aluno (#12) conta como nao cadastrada. */
export function usuariosPorEmail(emails: string[]) {
  return prisma.user.findMany({ where: { email: { in: emails }, ...SO_INTERNOS }, select: { id: true, nome: true, email: true, status: true } });
}

/**
 * Contas candidatas a destinatario de campanha: as dos departamentos dados ou, com `null`,
 * todas. Traz o status e o e-mail para o service aplicar a elegibilidade
 * (`elegivelParaCampanha`, models/campanha.model.ts), que nao fica repetida aqui.
 */
export function candidatosDestinatario(departamentos: string[] | null) {
  return prisma.user.findMany({
    where: departamentos ? { departmentId: { in: departamentos }, ...SO_INTERNOS } : SO_INTERNOS,
    select: { id: true, nome: true, email: true, status: true, department: { select: { name: true } } },
    orderBy: [{ nome: 'asc' }, { email: 'asc' }],
  });
}

/**
 * Grava a campanha e um evento por destinatario. Na agendada (W05) os eventos nascem sem
 * `tokenHash`: o token do link so e gerado no disparo, porque o token em claro nunca e gravado.
 */
export function criar(
  dados: { nome: string; template: string; agendadaPara?: Date | null; envioConfirmado?: boolean },
  eventos: { userId: string; destinatario: string; tokenHash: string | null }[],
) {
  return prisma.campaign.create({ data: { ...dados, status: 'AGENDADA', eventos: { create: eventos } } });
}

// ---- Agendamento e disparo automatico (W05) ---------------------------------------

/**
 * Instante usado nas escritas do agendamento: o relogio injetado (testes) ou o do BANCO, lido
 * na propria instrucao com a linha ja travada (`clock_timestamp()`, nao `now()`, que e o inicio
 * da transacao; licao do DT10), em UTC e no tipo da coluna.
 */
function instante(agora: Date | null) {
  const injetado = agora ? agora.toISOString() : null;
  return Prisma.sql`COALESCE((CAST(${injetado} AS timestamptz) AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))::timestamp(3)`;
}

export type CampanhaReivindicada = {
  id: string; nome: string; template: string; agendadaPara: Date; disparadaEm: Date; envioConfirmado: boolean;
};

/**
 * Reivindica ate `lote` campanhas agendadas vencidas numa instrucao so: trava as linhas com
 * `FOR UPDATE SKIP LOCKED` (outro disparador ao mesmo tempo pula as travadas em vez de esperar)
 * e grava `disparadaEm` com o instante lido depois da trava. Em READ COMMITTED, a linha que
 * outro disparador acabou de reivindicar e reavaliada na versao nova e cai pelo
 * `"disparadaEm" IS NULL`: so quem gravou recebe a campanha, entao ninguem envia duas vezes.
 */
export function reivindicarVencidas(agora: Date | null, lote: number) {
  const t = instante(agora);
  return prisma.$queryRaw<CampanhaReivindicada[]>`
    WITH alvo AS (
      SELECT "id" FROM "Campaign"
       WHERE "agendadaPara" IS NOT NULL AND "disparadaEm" IS NULL AND "canceladaEm" IS NULL
         AND "agendadaPara" <= ${t}
       ORDER BY "agendadaPara", "id"
       LIMIT ${lote}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE "Campaign" c SET "disparadaEm" = ${t}
      FROM alvo WHERE c."id" = alvo."id"
    RETURNING c."id", c."nome", c."template", c."agendadaPara", c."disparadaEm", c."envioConfirmado"`;
}

/** Eventos da campanha com o cadastro ATUAL de cada destinatario (elegibilidade no disparo). */
export function eventosParaDisparo(campaignId: string) {
  return prisma.campaignEvent.findMany({
    where: { campaignId },
    select: { id: true, userId: true, user: { select: { nome: true, email: true, status: true } } },
    orderBy: { id: 'asc' },
  });
}

/**
 * Prepara o envio da campanha reivindicada numa transacao: tira quem deixou de ser elegivel
 * (evento ainda sem e-mail nem token) e grava o hash do token e o e-mail atual de cada um.
 */
export function prepararEnvio(
  campaignId: string,
  remover: string[],
  enviar: { id: string; tokenHash: string; destinatario: string }[],
) {
  return prisma.$transaction([
    prisma.campaignEvent.deleteMany({ where: { campaignId, id: { in: remover }, enviadoEm: null, tokenHash: null } }),
    ...enviar.map((e) =>
      prisma.campaignEvent.update({ where: { id: e.id }, data: { tokenHash: e.tokenHash, destinatario: e.destinatario } }),
    ),
  ]);
}

/** Cancela no disparo a campanha ja reivindicada por este disparador (o motivo vai junto). */
export function cancelarNoDisparo(id: string, motivo: string) {
  return prisma.$executeRaw`
    UPDATE "Campaign" SET "canceladaEm" = "disparadaEm", "motivoCancelamento" = ${motivo}
     WHERE "id" = ${id} AND "disparadaEm" IS NOT NULL AND "canceladaEm" IS NULL`;
}

/**
 * Edita a campanha que ainda espera o disparo (nome, template, data). Uma instrucao so: se o
 * disparador estiver com a linha travada, o UPDATE espera e reavalia o WHERE na versao nova,
 * e a campanha que acabou de ser disparada nao muda (0 linhas). Devolve quantas linhas mudou.
 */
export function editarAgendada(id: string, dados: { nome?: string; template?: string; agendadaPara?: Date }) {
  return prisma.campaign.updateMany({
    where: { id, agendadaPara: { not: null }, disparadaEm: null, canceladaEm: null },
    data: dados,
  });
}

/** Cancela a campanha que ainda espera o disparo, com o relogio do banco lido depois da trava. */
export function cancelarAgendada(id: string, agora: Date | null = null) {
  const t = instante(agora);
  return prisma.$executeRaw`
    UPDATE "Campaign" SET "canceladaEm" = ${t}, "motivoCancelamento" = 'MANUAL'
     WHERE "id" = ${id} AND "agendadaPara" IS NOT NULL AND "disparadaEm" IS NULL AND "canceladaEm" IS NULL`;
}

export function listarComEventos() {
  return prisma.campaign.findMany({ include: { eventos: true }, orderBy: { criadoEm: 'desc' } });
}

/** Campanha com os eventos, o departamento ATUAL de cada destinatario e quantas vezes abriu o link. */
export function relatorio(id: string) {
  return prisma.campaign.findUnique({
    where: { id },
    // `_count.aberturas`: so a quantidade de aberturas do link (Melhorias #6); IP e user-agent nao saem daqui.
    include: { eventos: { include: { user: { select: { department: { select: { name: true } } } }, _count: { select: { aberturas: true } } } } },
  });
}

export function buscar(id: string) {
  return prisma.campaign.findUnique({ where: { id } });
}

/**
 * Quantos anexos (B23) estao ligados aos eventos da campanha: os ja analisados (FileScan) e os
 * em analise agora (reservas validas desde `reservasDesde`), para a exclusao nao apagar o evento
 * no meio de uma analise em curso.
 */
export async function contarAnalisesDaCampanha(id: string, validadeReservaMs: number) {
  const [analisados, [{ n: emAnalise }]] = await Promise.all([
    prisma.fileScan.count({ where: { campaignEvent: { campaignId: id } } }),
    // Reserva com heartbeat em dia, pelo relogio do banco (o mesmo da reserva e da renovacao).
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM "FileScanReserva" r JOIN "CampaignEvent" e ON e."id" = r."campaignEventId"
       WHERE e."campaignId" = ${id} AND r."criadoEm" >= ${reservaValidaDesde(validadeReservaMs)}`,
  ]);
  return analisados + emAnalise;
}

export function excluir(id: string) {
  return prisma.$transaction([
    prisma.campaignEvent.deleteMany({ where: { campaignId: id } }),
    prisma.campaign.delete({ where: { id } }),
  ]);
}

/** Marca `enviadoEm` nos eventos de quem recebeu o e-mail da campanha. */
export function marcarEnviados(campaignId: string, userIds: string[]) {
  return prisma.campaignEvent.updateMany({
    where: { campaignId, userId: { in: userIds } },
    data: { enviadoEm: new Date() },
  });
}
