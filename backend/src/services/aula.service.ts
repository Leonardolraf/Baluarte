import {
  cadastroAberto,
  cadastrosNaJanela,
  CADASTROS_POR_EMAIL_NA_JANELA,
  JANELA_CADASTRO_MS,
  lerVideo,
  paraDto,
  type AulaDto,
} from '../models/aula.model.js';
import { PERFIL_ALUNO } from '../models/dominio.model.js';
import * as repo from '../repositories/aula.repository.js';
import { falhar } from '../utils/resposta.js';
import { normalizarEmail } from '../utils/validacao.js';
import { registrarAuditoria } from './auditoria.service.js';
import { emitirLinkConta, hashSemSenha } from './linkConta.service.js';

// Regras da plataforma publica de videoaulas (#12): leitura e progresso (Aluno e perfis
// internos), gestao das aulas (Administrador) e o cadastro aberto, que cria SEMPRE uma conta
// Aluno Pendente e confirma o e-mail pelo mesmo link de conta do convite (linkConta.service).

/** Resposta unica do cadastro: nao revela se o e-mail ja tinha conta (anti-enumeracao). */
export const MSG_CADASTRO_GENERICA =
  'Se o e-mail puder ser cadastrado, você receberá em instantes um link para confirmar o endereço e criar sua senha.';

export async function listar(userId: string) {
  const aulas = await repo.listarComProgresso(userId);
  const dados: AulaDto[] = aulas.map((a) => paraDto(a, a.progressos[0]?.concluidaEm ?? null));
  return { dados, resumo: { total: dados.length, concluidas: dados.filter((a) => a.concluida).length } };
}

export async function ver(id: string, userId: string): Promise<AulaDto> {
  const aula = await repo.buscarComProgresso(id, userId);
  if (!aula) falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  return paraDto(aula, aula.progressos[0]?.concluidaEm ?? null);
}

/** Marca a aula como concluida (idempotente: 201 na primeira, 200 depois). */
export async function concluir(id: string, userId: string): Promise<{ aula: AulaDto; nova: boolean }> {
  if (!(await repo.buscar(id))) falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  let nova: boolean;
  try {
    nova = await repo.marcarConcluida(userId, id);
  } catch {
    // A aula foi excluida entre a leitura e a gravacao (FK): mesmo efeito de inexistente.
    falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  }
  if (nova) await registrarAuditoria(userId, 'CONCLUIR_AULA', id);
  return { aula: await ver(id, userId), nova };
}

/** Desfaz a conclusao (idempotente). */
export async function desmarcar(id: string, userId: string): Promise<AulaDto> {
  if (!(await repo.buscar(id))) falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  if (await repo.desmarcarConcluida(userId, id)) await registrarAuditoria(userId, 'DESMARCAR_AULA', id);
  return ver(id, userId);
}

/** Corpo ja validado pelas regras do model; aqui so a forma canonica da URL e da fonte. */
function dadosDaEntrada(corpo: Record<string, unknown>) {
  const d: Partial<repo.DadosAula> = {};
  if (corpo.titulo !== undefined) d.titulo = String(corpo.titulo).trim();
  if (corpo.descricao !== undefined) d.descricao = String(corpo.descricao).trim();
  if (corpo.videoUrl !== undefined) d.videoUrl = lerVideo(String(corpo.videoUrl))!.url;
  if (corpo.ordem !== undefined) d.ordem = Number(corpo.ordem);
  if (corpo.fonte !== undefined) d.fonte = typeof corpo.fonte === 'string' && corpo.fonte.trim() ? corpo.fonte.trim() : null;
  return d;
}

export async function criar(atorId: string, corpo: Record<string, unknown>): Promise<AulaDto> {
  const d = dadosDaEntrada(corpo);
  const aula = await repo.criar({ titulo: d.titulo!, descricao: d.descricao!, videoUrl: d.videoUrl!, ordem: d.ordem!, fonte: d.fonte ?? null });
  await registrarAuditoria(atorId, 'CRIAR_AULA', `${aula.id} (${aula.titulo})`);
  return paraDto(aula, null);
}

export async function atualizar(atorId: string, id: string, corpo: Record<string, unknown>): Promise<AulaDto> {
  const d = dadosDaEntrada(corpo);
  if (Object.keys(d).length === 0) falhar(400, 'Nenhum campo para atualizar', 'NADA_A_ATUALIZAR');
  if (!(await repo.buscar(id))) falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  const aula = await repo.atualizar(id, d);
  await registrarAuditoria(atorId, 'ATUALIZAR_AULA', `${id}: ${Object.keys(d).join(', ')}`);
  return ver(aula.id, atorId);
}

export async function excluir(atorId: string, id: string): Promise<void> {
  const aula = await repo.buscar(id);
  if (!aula || (await repo.excluir(id)) === 0) falhar(404, 'Aula não encontrada', 'AULA_NAO_ENCONTRADA');
  await registrarAuditoria(atorId, 'EXCLUIR_AULA', `${id} (${aula.titulo})`);
}

/**
 * Cadastro aberto (POST /aulas/cadastro, publico). Le SO nome e e-mail: o perfil e sempre Aluno
 * e o status Pendente (mass assignment: qualquer outro campo do corpo e ignorado). A conta so e
 * ativada pelo link enviado ao e-mail (o mesmo mecanismo do convite), que tambem cria a senha.
 *
 * Ordem: cadastro fechado (503) -> reserva no limite ANTES de qualquer operacao cara (DT09; cheio
 * = 429 sem gravar) -> conta. A resposta de sucesso e a mesma em todos os casos: e-mail novo
 * (cria e envia), Aluno ainda Pendente (reenvia o link) e qualquer outra conta existente (nada).
 * O hash descartavel e calculado sempre, para o tempo de resposta nao separar os casos.
 */
export async function cadastrarAluno(nomeBruto: string, emailBruto: string): Promise<void> {
  if (!cadastroAberto()) falhar(503, 'O cadastro na área de aulas está fechado no momento', 'CADASTRO_FECHADO');
  const nome = nomeBruto.trim();
  const email = normalizarEmail(emailBruto);
  const reserva = await repo.reservarCadastro(
    email,
    new Date(Date.now() - JANELA_CADASTRO_MS),
    CADASTROS_POR_EMAIL_NA_JANELA,
    cadastrosNaJanela(),
  );
  if (!reserva.id) falhar(429, 'Muitos pedidos de cadastro. Tente novamente mais tarde.', 'LIMITE_CADASTRO');

  const senhaHash = await hashSemSenha();
  let conta = await repo.contaDoEmail(email);
  if (!conta) {
    try {
      const nova = await repo.criarAluno({ nome, email, senhaHash });
      await registrarAuditoria(nova.id, 'CADASTRAR_ALUNO', nova.email);
      const enviado = await emitirLinkConta(nova, 'CONVITE', 'aulas');
      if (enviado) await registrarAuditoria(nova.id, 'ENVIAR_CONFIRMACAO_ALUNO', nova.email);
      return;
    } catch (e) {
      // Dois pedidos simultaneos do mesmo e-mail: o segundo perde a corrida da unicidade e segue
      // como "conta existente".
      if (!repo.ehViolacaoDeUnicidade(e)) throw e;
      conta = await repo.contaDoEmail(email);
    }
  }
  if (conta && conta.perfil === PERFIL_ALUNO && conta.status === 'Pendente') {
    if (await emitirLinkConta(conta, 'CONVITE', 'aulas')) await registrarAuditoria(conta.id, 'ENVIAR_CONFIRMACAO_ALUNO', conta.email);
  }
}
