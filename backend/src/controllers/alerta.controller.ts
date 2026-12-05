import type { Request, Response } from 'express';
import { usuarioDe } from '../middlewares/auth.middleware.js';
import { ALTERACAO, CADASTRO, PARAMETRO_ID, type TipoEventoAlerta } from '../models/alerta.model.js';
import * as alertaService from '../services/alerta.service.js';
import { enviar } from '../utils/resposta.js';
import { validar } from '../utils/esquemas.js';

// Controller dos alertas automaticos (W04, US-013): regras do usuario logado e o sino.

/** GET /alertas (Administrador/Analista): as regras do proprio usuario. */
export async function listar(req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await alertaService.listar(usuarioDe(req).id) });
}

/** POST /alertas: nome, tipoEvento, limiar (CVSS e taxa de clique) e canal (so EMAIL). */
export async function criar(req: Request, res: Response) {
  const corpo = validar(req.body, CADASTRO);
  const dados = await alertaService.criar(usuarioDe(req).id, {
    nome: String(corpo.nome).trim(),
    tipoEvento: corpo.tipoEvento as TipoEventoAlerta,
    limiar: corpo.limiar,
  });
  enviar(res, 201, {
    status: 'sucesso',
    mensagem: 'Alerta configurado com sucesso. Você será notificado quando a condição for atingida.',
    dados,
  });
}

/** PATCH /alertas/:id: liga ou pausa a regra. */
export async function alterar(req: Request, res: Response) {
  const { id } = validar(req.params, PARAMETRO_ID);
  const { ativo } = validar(req.body, ALTERACAO);
  const dados = await alertaService.alterarAtivo(usuarioDe(req).id, String(id), ativo as boolean);
  enviar(res, 200, { status: 'sucesso', mensagem: ativo ? 'Alerta ativado' : 'Alerta pausado', dados });
}

/** DELETE /alertas/:id. */
export async function excluir(req: Request, res: Response) {
  const { id } = validar(req.params, PARAMETRO_ID);
  await alertaService.excluir(usuarioDe(req).id, String(id));
  enviar(res, 200, { status: 'sucesso', mensagem: 'Alerta excluído' });
}

/** GET /alertas/disparos: o sino (ultimos disparos + nao lidos em `resumo`). */
export async function disparos(req: Request, res: Response) {
  const { dados, naoLidos } = await alertaService.sino(usuarioDe(req).id);
  enviar(res, 200, { status: 'sucesso', dados, resumo: { naoLidos } });
}

/** POST /alertas/disparos/lidos: marca todos como lidos. */
export async function marcarLidos(req: Request, res: Response) {
  const marcados = await alertaService.marcarLidos(usuarioDe(req).id);
  enviar(res, 200, { status: 'sucesso', mensagem: 'Alertas marcados como lidos', dados: { marcados } });
}
