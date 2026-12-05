import type { Request, Response } from 'express';
import { usuarioDe } from '../middlewares/auth.middleware.js';
import { CONSULTA, INICIO } from '../models/varredura.model.js';
import * as varreduraService from '../services/varredura.service.js';
import { enviar } from '../utils/resposta.js';
import { validar } from '../utils/esquemas.js';

// Controller de varreduras (scanner simulado).

/** POST /scans (contrato N2 AT1; Administrador/Analista). */
export async function iniciar(req: Request, res: Response) {
  const { ativoId, modo } = validar(req.body, INICIO);
  const dados = await varreduraService.iniciar(usuarioDe(req).id, String(ativoId), modo === 'REAL' ? 'REAL' : 'SIMULADO');
  return enviar(res, 201, { status: 'sucesso', mensagem: 'Varredura enfileirada com sucesso', dados });
}

/** GET /scans (lista tecnica, so quem opera a plataforma: RN-006), com o progresso de cada uma (B26). */
export async function listar(_req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await varreduraService.listar() });
}

/** GET /scans/configuracao (W01): o modo real esta ligado? Quais hosts estao autorizados? */
export async function configuracao(_req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: varreduraService.configuracao() });
}

/** GET /scans/:id (B26): uma varredura so, com o progresso, para a tela acompanhar. */
export async function detalhe(req: Request, res: Response) {
  const { id } = validar(req.params, CONSULTA);
  enviar(res, 200, { status: 'sucesso', dados: await varreduraService.detalhe(String(id)) });
}

/** POST /scans/:id/cancelar (W09; Administrador/Analista): cancela a varredura em fila ou em andamento. */
export async function cancelar(req: Request, res: Response) {
  const { id } = validar(req.params, CONSULTA);
  const dados = await varreduraService.cancelar(usuarioDe(req).id, String(id));
  enviar(res, 200, { status: 'sucesso', mensagem: 'Varredura cancelada', dados });
}

/** POST /scans/:id/repetir (W09; Administrador/Analista): nova varredura no mesmo ativo. */
export async function repetir(req: Request, res: Response) {
  const { id } = validar(req.params, CONSULTA);
  const dados = await varreduraService.repetir(usuarioDe(req).id, String(id));
  enviar(res, 201, { status: 'sucesso', mensagem: 'Varredura enfileirada com sucesso', dados });
}
