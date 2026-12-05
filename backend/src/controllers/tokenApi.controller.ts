import type { Request, Response } from 'express';
import { usuarioDe } from '../middlewares/auth.middleware.js';
import { EMISSAO } from '../models/tokenApi.model.js';
import * as service from '../services/tokenApi.service.js';
import { enviar } from '../utils/resposta.js';
import { idRecurso, regra, regrasDePaginacao, validar } from '../utils/esquemas.js';

// W03 (US-014): gerenciamento dos tokens da API externa (tela de integracoes, so Administrador).
// O token em claro so sai na resposta da emissao.

const TAMANHO_MAXIMO = 100;
const TAMANHO_PADRAO = 20;

/** POST /tokens-api (Administrador): gera um token e o devolve UMA vez. */
export async function emitir(req: Request, res: Response) {
  const corpo = validar(req.body, EMISSAO);
  const dados = await service.emitir(usuarioDe(req).id, corpo);
  res.set('Cache-Control', 'no-store');
  enviar(res, 201, {
    status: 'sucesso',
    mensagem: 'Salve este token agora. Ele não será exibido novamente por segurança.',
    dados,
  });
}

/** GET /tokens-api (Administrador): lista paginada com o estado (ativo/expirado/revogado). */
export async function listar(req: Request, res: Response) {
  validar(req.query, regrasDePaginacao(TAMANHO_MAXIMO));
  const pagina = Number(req.query.pagina) || 1;
  const tamanho = Number(req.query.tamanho) || TAMANHO_PADRAO;
  const { lista, resumo } = await service.listar(pagina, tamanho);
  enviar(res, 200, { status: 'sucesso', dados: lista, resumo });
}

/** DELETE /tokens-api/:id (Administrador): revoga o token na hora. */
export async function revogar(req: Request, res: Response) {
  const { id } = validar(req.params, [regra('id', idRecurso, 'Token inválido', 'TOKEN_API_ID_INVALIDO')]);
  await service.revogar(usuarioDe(req).id, id as string);
  enviar(res, 200, {
    status: 'sucesso',
    mensagem: 'Token revogado com sucesso. Integrações que o utilizavam deixarão de funcionar imediatamente.',
  });
}
