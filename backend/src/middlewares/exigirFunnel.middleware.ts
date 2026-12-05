// Recusa a requisicao que nao chegou pelo Tailscale Funnel (EXIGIR_FUNNEL=1). Regra, motivo e
// excecoes em config/exigirFunnel.ts. So e registrado no app quando a variavel liga.
import type { Request, Response, NextFunction } from 'express';
import { erro } from '../utils/resposta.js';
import { CABECALHO_FUNNEL, VALOR_FUNNEL } from '../config/exigirFunnel.js';

// O mesmo casamento do `app.get('/health')` do Express (sem diferenca de caixa, barra final
// opcional), para a excecao valer exatamente onde a rota responde. `req.path` nao traz a query.
const HEALTH = /^\/health\/?$/i;

export function exigirFunnel(req: Request, res: Response, next: NextFunction) {
  if (HEALTH.test(req.path)) return next();
  if (req.get(CABECALHO_FUNNEL) === VALOR_FUNNEL) return next();
  return erro(res, 403, 'Acesso permitido somente pelo endereço público da plataforma', 'ORIGEM_NAO_PERMITIDA');
}
