import type { Request, Response } from 'express';
import { usuarioDe } from '../middlewares/auth.middleware.js';
import { ALTERACAO, CADASTRO, CADASTRO_ALUNO, CAMPOS_ALTERACAO, PARAMETRO_ID } from '../models/aula.model.js';
import * as aulaService from '../services/aula.service.js';
import { enviar } from '../utils/resposta.js';
import { validar } from '../utils/esquemas.js';

// Controller da plataforma publica de videoaulas (#12).

function idDaAula(req: Request): string {
  return String(validar(req.params, PARAMETRO_ID).id);
}

/** So os campos editaveis da aula (o resto do corpo e ignorado). */
function camposDaAula(corpo: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(CAMPOS_ALTERACAO.filter((c) => corpo[c] !== undefined).map((c) => [c, corpo[c]]));
}

/** GET /aulas (Aluno e perfis internos): o curso na ordem, com o progresso de quem pede. */
export async function listar(req: Request, res: Response) {
  const { dados, resumo } = await aulaService.listar(usuarioDe(req).id);
  enviar(res, 200, { status: 'sucesso', dados, resumo });
}

/** GET /aulas/:id. */
export async function ver(req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await aulaService.ver(idDaAula(req), usuarioDe(req).id) });
}

/** POST /aulas/:id/concluir (idempotente: 201 quando grava, 200 se ja estava concluida). */
export async function concluir(req: Request, res: Response) {
  const { aula, nova } = await aulaService.concluir(idDaAula(req), usuarioDe(req).id);
  enviar(res, nova ? 201 : 200, { status: 'sucesso', mensagem: 'Aula concluída', dados: aula });
}

/** DELETE /aulas/:id/concluir (idempotente). */
export async function desmarcar(req: Request, res: Response) {
  const dados = await aulaService.desmarcar(idDaAula(req), usuarioDe(req).id);
  enviar(res, 200, { status: 'sucesso', mensagem: 'Conclusão desfeita', dados });
}

/** POST /aulas (Administrador). */
export async function criar(req: Request, res: Response) {
  const corpo = validar(req.body, CADASTRO);
  const dados = await aulaService.criar(usuarioDe(req).id, camposDaAula(corpo));
  enviar(res, 201, { status: 'sucesso', mensagem: 'Aula cadastrada', dados });
}

/** PATCH /aulas/:id (Administrador). */
export async function atualizar(req: Request, res: Response) {
  const id = idDaAula(req);
  const corpo = validar(req.body, ALTERACAO);
  const dados = await aulaService.atualizar(usuarioDe(req).id, id, camposDaAula(corpo));
  enviar(res, 200, { status: 'sucesso', mensagem: 'Aula atualizada', dados });
}

/** DELETE /aulas/:id (Administrador). */
export async function excluir(req: Request, res: Response) {
  await aulaService.excluir(usuarioDe(req).id, idDaAula(req));
  enviar(res, 200, { status: 'sucesso', mensagem: 'Aula excluída' });
}

/**
 * POST /aulas/cadastro (publico). So `nome` e `email` saem do corpo; perfil, status, senha e
 * qualquer outro campo sao ignorados. 202: o cadastro so vale depois da confirmacao do e-mail,
 * e a resposta e a mesma para e-mail novo ou ja cadastrado.
 */
export async function cadastrarAluno(req: Request, res: Response) {
  const { nome, email } = validar(req.body, CADASTRO_ALUNO);
  await aulaService.cadastrarAluno(String(nome), String(email));
  enviar(res, 202, { status: 'sucesso', mensagem: aulaService.MSG_CADASTRO_GENERICA });
}
