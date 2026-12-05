import type { Request, Response } from 'express';
import { usuarioDe } from '../middlewares/auth.middleware.js';
import * as treinamentoService from '../services/treinamento.service.js';
import { enviar } from '../utils/resposta.js';

// Controller do treinamento pos-clique. Dentro do sistema (com login), `:token` e o id do
// evento de campanha; pelo link do e-mail simulado (publico), e o token aleatorio do link.

/** GET /treinamentos/consolidado (Administrador/Analista). */
export async function consolidado(_req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await treinamentoService.consolidado() });
}

/** GET /treinamentos/:token (com login). */
export async function ver(req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await treinamentoService.ver(usuarioDe(req), req.params.token) });
}

/** POST /treinamentos/:token/concluir (com login). */
export async function concluir(req: Request, res: Response) {
  const dados = await treinamentoService.concluir(usuarioDe(req), req.params.token);
  return enviar(res, 200, { status: 'sucesso', mensagem: 'Treinamento concluído', dados });
}

/**
 * GET /treinamentos/link/:token (publico). IP e user-agent so alimentam a contagem de aberturas
 * (Melhorias #6) e nunca voltam na resposta. `req.ip` segue o `trust proxy` do app (TRUST_PROXY,
 * config/trustProxy.ts): sem a variavel e o IP do proxy mais proximo; com n saltos, o endereco
 * que o n-esimo proxy viu. E o unico uso de `req.ip` na API.
 */
export async function abrirPeloLink(req: Request, res: Response) {
  const origem = { ip: req.ip, userAgent: req.get('user-agent') };
  return enviar(res, 200, { status: 'sucesso', dados: await treinamentoService.abrirPeloLink(req.params.token, origem) });
}

/** POST /treinamentos/link/:token/concluir (publico). */
export async function concluirPeloLink(req: Request, res: Response) {
  const dados = await treinamentoService.concluirPeloLink(req.params.token);
  return enviar(res, 200, { status: 'sucesso', mensagem: 'Treinamento concluído', dados });
}

/**
 * POST /treinamentos/link/:token/reportar (publico). O frontend pede confirmacao antes de
 * chamar (um GET nao registra nada: leitores de e-mail e antivirus que pre-visitam links
 * nao "reportam" por engano).
 */
export async function reportar(req: Request, res: Response) {
  const dados = await treinamentoService.reportar(req.params.token);
  return enviar(res, 200, { status: 'sucesso', mensagem: 'E-mail reportado. Obrigado por avisar a equipe de segurança.', dados });
}

/**
 * POST /treinamentos/link/:token/submeter (publico). Submissao do formulario de login falso (#7).
 * O corpo da requisicao e IGNORADO de proposito: a pagina falsa envia so o sinal de submissao, e
 * nenhum valor dos campos — jamais a senha — e lido, gravado ou logado. Idempotente, no estilo do
 * /reportar: so o EVENTO (submeteuEm) fica, para a metrica "Submeteram credenciais" do funil e o
 * treinamento na hora.
 */
export async function submeterPeloLink(req: Request, res: Response) {
  const dados = await treinamentoService.submeterPeloLink(req.params.token);
  return enviar(res, 200, {
    status: 'sucesso',
    mensagem: 'Isto era uma simulação de phishing. Você acabou de enviar seus dados em uma página falsa — mas nada do que você digitou foi guardado.',
    dados,
  });
}
