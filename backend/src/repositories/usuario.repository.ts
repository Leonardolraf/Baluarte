import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { PERFIS } from '../models/dominio.model.js';
import type { AlteracaoUsuario } from '../models/usuario.model.js';
import { normalizarEmail } from '../utils/validacao.js';

// Acesso a dados de usuarios e helpers de e-mail compartilhados com o auth. As funcoes que
// recebem `db` rodam no cliente padrao ou dentro de uma transacao (`emTransacao`).

type Db = Prisma.TransactionClient;


/** Verifica se um e-mail ja pertence a outro usuario (a coluna e citext: ignora maiusculas). */
export async function emailEmUso(email: string, excetoId?: string): Promise<boolean> {
  const dono = await prisma.user.findUnique({ where: { email: normalizarEmail(email) }, select: { id: true } });
  return dono !== null && dono.id !== excetoId;
}

/** Localiza um usuario pelo e-mail, ignorando maiusculas (coluna citext). */
export async function localizarPorEmail(email: string) {
  return prisma.user.findUnique({ where: { email: normalizarEmail(email) } });
}

export function buscarPorId(id: string, db: Db = prisma) {
  return db.user.findUnique({ where: { id } });
}

/**
 * Usuario da requisicao autenticada (exigeSessao), com a ciencia do aviso de monitoramento na
 * versao em vigor carregada na MESMA consulta (include filtrado por versao, take 1): o gate
 * exigeCienciaAviso nao custa consulta extra por requisicao. `cienciaAvisoEm` e o instante da
 * ciencia dessa versao, ou null (sem ciencia, ou so de versao antiga).
 */
export async function buscarParaSessao(id: string, versaoAviso: string) {
  const u = await prisma.user.findUnique({
    where: { id },
    include: { ciencias: { where: { versao: versaoAviso }, take: 1, select: { registradaEm: true } } },
  });
  if (!u) return null;
  const { ciencias, ...usuario } = u;
  return { ...usuario, cienciaAvisoEm: ciencias[0]?.registradaEm ?? null };
}

/** Id do dono de um e-mail ja normalizado (ou null). */
export function donoDoEmail(email: string, db: Db = prisma) {
  return db.user.findUnique({ where: { email }, select: { id: true } });
}

/** Usuario como a API devolve: departamento achatado para o nome (ou null). */
export const SELECT_USUARIO = {
  id: true, nome: true, email: true, perfil: true, status: true, criadoEm: true,
  department: { select: { name: true } },
} as const;

export function mapUsuario<T extends { department: { name: string } | null }>(u: T) {
  const { department, ...resto } = u;
  return { ...resto, departamento: department?.name ?? null };
}

/**
 * So as contas internas (PERFIS). As contas Aluno do cadastro aberto das aulas (#12) nao entram
 * na gestao de usuarios, nas campanhas nem nas contagens do aviso de monitoramento.
 */
export const SO_INTERNOS = { perfil: { in: PERFIS } } as const;

export async function listar() {
  return (await prisma.user.findMany({ where: SO_INTERNOS, select: SELECT_USUARIO, orderBy: { criadoEm: 'asc' } })).map(mapUsuario);
}

export function criar(dados: { nome: string; email: string; perfil: string; senhaHash: string; departmentId: string | null }) {
  return prisma.user.create({ data: { ...dados, status: 'Pendente' }, include: { department: true } });
}

export function atualizar(id: string, dados: AlteracaoUsuario, db: Db = prisma) {
  return db.user.update({ where: { id }, data: dados, select: SELECT_USUARIO });
}

export function excluir(id: string, db: Db = prisma) {
  return db.user.delete({ where: { id } });
}

/** Quantos eventos de campanha o usuario tem (historico que impede a exclusao). */
export function contarEventosCampanha(userId: string, db: Db = prisma) {
  return db.campaignEvent.count({ where: { userId } });
}

/**
 * Quantas ciencias do aviso de monitoramento o usuario registrou, de qualquer versao (B18):
 * a prova de que a pessoa foi avisada impede a exclusao da conta.
 */
export function contarCiencias(userId: string, db: Db = prisma) {
  return db.monitoringAcknowledgement.count({ where: { userId } });
}

/**
 * Trava a linha do usuario ate o fim da transacao (FOR UPDATE). Na exclusao, vem ANTES das
 * contagens: uma ciencia gravada ao mesmo tempo (o INSERT segura a linha do usuario pela FK)
 * termina antes e entra na contagem, ou espera a exclusao e falha pela FK. Sem a trava, a
 * contagem podia dar zero e o DELETE apagar a ciencia recem-gravada pela cascata.
 */
export async function travar(id: string, db: Db): Promise<void> {
  await db.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
}

/** Transacao para as regras que dependem do estado atual (check-then-act atomico). */
export function emTransacao<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * Administradores com status 'Ativo' alem do usuario informado. 'Pendente' nao conta:
 * conta pendente nao entra por login, entao nao garante acesso administrativo (B10).
 */
export function contarOutrosAdmins(tx: Db, excetoId: string) {
  return tx.user.count({ where: { perfil: 'Administrador', status: 'Ativo', id: { not: excetoId } } });
}
