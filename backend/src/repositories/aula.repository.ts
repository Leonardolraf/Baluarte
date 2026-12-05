import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { PERFIL_ALUNO } from '../models/dominio.model.js';

// Acesso a dados da area de videoaulas (#12): aulas, progresso por pessoa, a conta Aluno do
// cadastro aberto e o limitador do cadastro (CadastroAlunoPedido).

const ORDEM = [{ ordem: 'asc' as const }, { titulo: 'asc' as const }, { id: 'asc' as const }];

/** Todas as aulas, na ordem do curso, com a conclusao de quem pede (se houver). */
export function listarComProgresso(userId: string) {
  return prisma.aula.findMany({
    orderBy: ORDEM,
    include: { progressos: { where: { userId }, select: { concluidaEm: true }, take: 1 } },
  });
}

export function buscarComProgresso(id: string, userId: string) {
  return prisma.aula.findUnique({
    where: { id },
    include: { progressos: { where: { userId }, select: { concluidaEm: true }, take: 1 } },
  });
}

export function buscar(id: string) {
  return prisma.aula.findUnique({ where: { id } });
}

export interface DadosAula {
  titulo: string;
  descricao: string;
  videoUrl: string;
  fonte: string | null;
  ordem: number;
}

export function criar(dados: DadosAula) {
  return prisma.aula.create({ data: dados });
}

export function atualizar(id: string, dados: Partial<DadosAula>) {
  return prisma.aula.update({ where: { id }, data: dados });
}

/** Exclui a aula (o progresso dela cai em cascata). Devolve quantas linhas saiu (0 = nao existia). */
export async function excluir(id: string): Promise<number> {
  return (await prisma.aula.deleteMany({ where: { id } })).count;
}

/** Marca a aula como concluida pela pessoa; idempotente. Devolve se gravou agora. */
export async function marcarConcluida(userId: string, aulaId: string): Promise<boolean> {
  const r = await prisma.aulaProgresso.createMany({ data: [{ userId, aulaId }], skipDuplicates: true });
  return r.count > 0;
}

/** Desfaz a conclusao; idempotente. Devolve se havia o que desfazer. */
export async function desmarcarConcluida(userId: string, aulaId: string): Promise<boolean> {
  return (await prisma.aulaProgresso.deleteMany({ where: { userId, aulaId } })).count > 0;
}

// ---- Cadastro aberto ----------------------------------------------------------

/** Dono do e-mail (citext), com o que o cadastro precisa saber. */
export function contaDoEmail(email: string) {
  return prisma.user.findUnique({ where: { email }, select: { id: true, nome: true, email: true, perfil: true, status: true } });
}

/** Cria a conta do cadastro aberto: SEMPRE perfil Aluno, Pendente, sem departamento. */
export function criarAluno(dados: { nome: string; email: string; senhaHash: string }) {
  return prisma.user.create({
    data: { nome: dados.nome, email: dados.email, senhaHash: dados.senhaHash, perfil: PERFIL_ALUNO, status: 'Pendente' },
    select: { id: true, nome: true, email: true },
  });
}

export function ehViolacaoDeUnicidade(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

export type ReservaCadastro = { id: string | null; doEmail: number; total: number };

/**
 * Reserva uma vaga no limite do cadastro ANTES de criar a conta e mandar o e-mail (DT09): conta e
 * grava numa instrucao so, sob um advisory lock da transacao (chave unica do limitador: os dois
 * limites, por e-mail e total, sao conferidos juntos). Poda os pedidos de antes da janela no
 * mesmo lote (o e-mail nao fica guardado alem dela). Limite cheio = nada gravado, `id` null.
 */
export async function reservarCadastro(email: string, desde: Date, maxPorEmail: number, maxTotal: number): Promise<ReservaCadastro> {
  const id = randomUUID();
  const agora = new Date().toISOString();
  const inicio = desde.toISOString();
  const [, , linhas] = await prisma.$transaction([
    // Duas chaves de 32 bits (espaco proprio), como os limitadores do auth.
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('baluarte.CadastroAlunoPedido'), 0)`,
    prisma.$executeRaw`DELETE FROM "CadastroAlunoPedido" WHERE "criadoEm" < ${inicio}::timestamp(3)`,
    prisma.$queryRaw<Array<{ doEmail: number; total: number; id: string | null }>>`
      WITH atual AS (
        SELECT count(*) FILTER (WHERE "email" = ${email}::citext)::int AS "doEmail", count(*)::int AS total
          FROM "CadastroAlunoPedido" WHERE "criadoEm" >= ${inicio}::timestamp(3)
      ), nova AS (
        INSERT INTO "CadastroAlunoPedido" ("id", "email", "criadoEm")
        SELECT ${id}, ${email}::citext, ${agora}::timestamp(3) FROM atual
         WHERE "doEmail" < ${maxPorEmail} AND total < ${maxTotal}
        RETURNING "id"
      )
      SELECT atual."doEmail", atual.total, (SELECT "id" FROM nova) AS id FROM atual`,
  ]);
  return linhas[0];
}
