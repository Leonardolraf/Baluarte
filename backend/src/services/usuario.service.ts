import { PERFIL_ALUNO } from '../models/dominio.model.js';
import type { AlteracaoUsuario, Ator, CadastroUsuario, PerfilProprio, UsuarioAtual } from '../models/usuario.model.js';
import { nomeDoDepartamento, resolverDepartamento } from '../repositories/departamento.repository.js';
import * as repo from '../repositories/usuario.repository.js';
import { falhar } from '../utils/resposta.js';
import { normalizarEmail } from '../utils/validacao.js';
import { registrarAuditoria } from './auditoria.service.js';
import { emitirLinkConta, hashSemSenha } from './linkConta.service.js';

// Regras de usuarios: cadastro por convite (sem senha provisoria), edicao e exclusao com
// a regra do ultimo administrador, e o envio de convite/link de redefinicao pelo operador.

/** Cadastro (contrato N2 AT1). A conta nasce Pendente e recebe o convite por e-mail. */
export async function criar(ator: Ator, entrada: CadastroUsuario) {
  // So o Administrador cria Administrador.
  if (entrada.perfil === 'Administrador' && ator.perfil !== 'Administrador')
    falhar(403, 'Acesso negado para o seu perfil', 'PERFIL_SEM_PERMISSAO');
  // Extensao compativel do contrato: departamento opcional, pelo nome.
  const departmentId = await resolverDepartamento(entrada.departamento);
  if (departmentId === 'invalido') falhar(400, 'Departamento inválido', 'DEPARTAMENTO_INVALIDO');

  const email = normalizarEmail(entrada.email);
  if (await repo.emailEmUso(email)) falhar(409, 'Email já cadastrado', 'EMAIL_DUPLICADO');

  // Nao existe senha provisoria: a conta nasce Pendente, sem senha utilizavel, e a
  // pessoa cria a propria senha pelo link do convite enviado por e-mail.
  const usuario = await repo.criar({
    nome: entrada.nome, email, perfil: entrada.perfil, senhaHash: await hashSemSenha(), departmentId: departmentId ?? null,
  });
  await registrarAuditoria(ator.id, 'CRIAR_USUARIO', `${usuario.id} (${usuario.email}, ${usuario.perfil})`);
  // Falha no envio nao desfaz o cadastro: o convite pode ser reenviado (POST /users/:id/convite).
  const conviteEnviado = await emitirLinkConta(usuario, 'CONVITE');
  if (conviteEnviado) await registrarAuditoria(ator.id, 'ENVIAR_CONVITE', usuario.email);
  return {
    idUsuario: usuario.id,
    nome: usuario.nome,
    email: usuario.email,
    perfil: usuario.perfil,
    departamento: usuario.department?.name ?? null,
    conviteEnviado,
  };
}

export async function listar() {
  const usuarios = await repo.listar();
  const resumo = {
    total: usuarios.length,
    Administrador: usuarios.filter((u) => u.perfil === 'Administrador').length,
    Analista: usuarios.filter((u) => u.perfil === 'Analista').length,
    Colaborador: usuarios.filter((u) => u.perfil === 'Colaborador').length,
  };
  return { usuarios, resumo };
}

/**
 * Dados do usuario logado (GET /me, so exigeSessao: responde tambem a quem ainda nao deu
 * ciencia do aviso). `cienciaAvisoPendente` sai da ciencia ja carregada por exigeSessao
 * (`cienciaAvisoEm`, mesma consulta do usuario), sem consulta extra. O campo so orienta o
 * cliente (rotear para a tela do aviso e explicar); quem decide acesso e o 403
 * CIENCIA_AVISO_PENDENTE do gate exigeCienciaAviso nas demais rotas, nunca este campo.
 */
export async function perfilDe(u: UsuarioAtual): Promise<PerfilProprio> {
  return {
    id: u.id,
    nome: u.nome,
    email: u.email,
    perfil: u.perfil,
    status: u.status,
    departamento: await nomeDoDepartamento(u.departmentId),
    // O Aluno (#12) nao tem estacao monitorada: o aviso nao se aplica a ele.
    cienciaAvisoPendente: u.perfil !== PERFIL_ALUNO && u.cienciaAvisoEm === null,
  };
}

/** Edicao pelo Administrador. `dados` ja vem validado no formato; `departamento` vem pelo nome. */
export async function atualizar(ator: Ator, id: string, dados: AlteracaoUsuario, departamento: unknown) {
  const departmentId = await resolverDepartamento(departamento);
  if (departmentId === 'invalido') falhar(400, 'Departamento inválido', 'DEPARTAMENTO_INVALIDO');
  if (departmentId !== undefined) dados.departmentId = departmentId;
  if (Object.keys(dados).length === 0) falhar(400, 'Nenhum campo para atualizar', 'NADA_A_ATUALIZAR');

  // Regras que dependem do estado atual rodam numa transacao (check-then-act atomico).
  const atualizado = await repo.emTransacao(async (tx) => {
    const alvo = await repo.buscarPorId(id, tx);
    if (!alvo || alvo.perfil === PERFIL_ALUNO) falhar(404, 'Usuário não encontrado', 'USUARIO_NAO_ENCONTRADO');
    if (dados.email !== undefined) {
      const dono = await repo.donoDoEmail(dados.email, tx);
      if (dono && dono.id !== alvo.id) falhar(409, 'Email já cadastrado', 'EMAIL_DUPLICADO');
    }
    // "Admin ativo" = perfil Administrador com status 'Ativo' (Pendente nao entra por login).
    const eraAdminAtivo = alvo.perfil === 'Administrador' && alvo.status === 'Ativo';
    const deixaDeSerAdminAtivo =
      (dados.perfil ?? alvo.perfil) !== 'Administrador' || (dados.status ?? alvo.status) !== 'Ativo';
    if (eraAdminAtivo && deixaDeSerAdminAtivo && (await repo.contarOutrosAdmins(tx, alvo.id)) === 0)
      falhar(409, 'Não é possível rebaixar o único administrador ativo', 'ULTIMO_ADMIN');
    return repo.atualizar(alvo.id, dados, tx);
  });

  await registrarAuditoria(ator.id, 'ATUALIZAR_USUARIO', `${id}: ${Object.keys(dados).join(', ')}`);
  return repo.mapUsuario(atualizado);
}

/**
 * Exclusao pelo Administrador. Quem tem historico de campanha ou ciencia registrada do aviso
 * de monitoramento so pode ser inativado. Ordem das recusas: propria conta (422), inexistente
 * (404), ultimo administrador, historico de campanha e ciencia (409).
 */
export async function excluir(ator: Ator, id: string): Promise<void> {
  if (id === ator.id) falhar(422, 'Você não pode excluir a própria conta', 'AUTO_EXCLUSAO');
  const email = await repo.emTransacao(async (tx) => {
    // Trava a conta antes das contagens: nada novo entra nelas ate o DELETE (ver repo.travar).
    await repo.travar(id, tx);
    const alvo = await repo.buscarPorId(id, tx);
    if (!alvo || alvo.perfil === PERFIL_ALUNO) falhar(404, 'Usuário não encontrado', 'USUARIO_NAO_ENCONTRADO');
    if (alvo.perfil === 'Administrador' && alvo.status === 'Ativo' && (await repo.contarOutrosAdmins(tx, alvo.id)) === 0)
      falhar(409, 'Não é possível excluir o único administrador ativo', 'ULTIMO_ADMIN');
    // Quem ja participou de campanha nao e excluido (onDelete: Restrict): apagar
    // distorceria as metricas historicas. Inativar a conta tem o mesmo efeito de acesso.
    if (await repo.contarEventosCampanha(alvo.id, tx))
      falhar(409, 'Usuário com histórico em campanhas de phishing: inative a conta em vez de excluir', 'USUARIO_COM_HISTORICO');
    // B18 (decisao do Leo, 10/10/2026): a ciencia do aviso de monitoramento e a prova de que a
    // pessoa foi avisada; excluir a conta a apagaria (a FK e Cascade). Qualquer versao conta.
    // Inativar mantem a prova e tira o acesso. O Cascade do schema fica so como rede de
    // seguranca para quem apaga a conta por SQL direto, fora da API.
    if (await repo.contarCiencias(alvo.id, tx))
      falhar(409, 'Usuário com ciência registrada do aviso de monitoramento: inative a conta em vez de excluir', 'USUARIO_COM_CIENCIA');
    // Preferencias e tokens de redefinicao caem em cascata (onDelete: Cascade).
    await repo.excluir(alvo.id, tx);
    return alvo.email;
  });
  await registrarAuditoria(ator.id, 'EXCLUIR_USUARIO', `${id} (${email})`);
}

/** Reenvia o convite de uma conta Pendente (Administrador/Analista). */
export async function reenviarConvite(ator: Ator, id: string): Promise<string> {
  const alvo = await repo.buscarPorId(id);
  if (!alvo || alvo.perfil === PERFIL_ALUNO) falhar(404, 'Usuário não encontrado', 'USUARIO_NAO_ENCONTRADO');
  // Mesma regra do cadastro: so o Administrador cuida de contas de Administrador.
  if (alvo.perfil === 'Administrador' && ator.perfil !== 'Administrador')
    falhar(403, 'Acesso negado para o seu perfil', 'PERFIL_SEM_PERMISSAO');
  if (alvo.status !== 'Pendente')
    falhar(409, 'O convite só pode ser reenviado para contas pendentes', 'USUARIO_NAO_PENDENTE');
  if (!(await emitirLinkConta(alvo, 'CONVITE')))
    falhar(502, 'Não foi possível enviar o e-mail. Tente novamente.', 'EMAIL_NAO_ENVIADO');
  await registrarAuditoria(ator.id, 'ENVIAR_CONVITE', alvo.email);
  return alvo.email;
}

/**
 * O Administrador dispara o link de redefinicao de um usuario. Rota propria (e nao a
 * publica /auth/reset-password) para registrar QUEM pediu e nao gastar o limite de
 * pedidos do dono da conta. Conta Pendente usa o convite; Inativa nao recebe link.
 */
export async function enviarRedefinicao(ator: Ator, id: string): Promise<string> {
  const alvo = await repo.buscarPorId(id);
  if (!alvo || alvo.perfil === PERFIL_ALUNO) falhar(404, 'Usuário não encontrado', 'USUARIO_NAO_ENCONTRADO');
  if (alvo.status !== 'Ativo') falhar(409, 'O link de redefinição só é enviado para contas ativas', 'USUARIO_NAO_ATIVO');
  if (!(await emitirLinkConta(alvo, 'RESET')))
    falhar(502, 'Não foi possível enviar o e-mail. Tente novamente.', 'EMAIL_NAO_ENVIADO');
  await registrarAuditoria(ator.id, 'ENVIAR_RESET_SENHA', alvo.email);
  return alvo.email;
}
