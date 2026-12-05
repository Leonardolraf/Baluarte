import type { Request, Response } from 'express';
import { PERFIL_DA_VISAO_API } from '../models/tokenApi.model.js';
import * as dashboardService from '../services/dashboard.service.js';
import { enviar } from '../utils/resposta.js';

// W03 (US-014): leituras da API REST externa (/api/v1), autenticadas por token de API
// (middlewares/tokenApi.middleware.ts). Sao as mesmas leituras do painel, com o mesmo envelope
// { status, dados, resumo } e as mesmas regras de query (filtros, paginacao): achados, ativos e
// campanhas reaproveitam os controllers de leitura, que nao dependem de quem esta logado. A API
// externa nao escreve nada.
export { listar as vulnerabilidades } from './vulnerabilidade.controller.js';
export { listar as ativos } from './ativo.controller.js';
export { listar as campanhas } from './campanha.controller.js';

/** GET /v1/dashboard: a visao dos operadores (KPIs tecnicos e humanos), so leitura. */
export async function dashboard(_req: Request, res: Response) {
  enviar(res, 200, { status: 'sucesso', dados: await dashboardService.painel(PERFIL_DA_VISAO_API) });
}
