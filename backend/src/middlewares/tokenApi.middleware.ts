import type { Request, Response, NextFunction } from 'express';
import { CODIGO_TOKEN_INVALIDO, JANELA_LIMITE_MS, MENSAGEM_TOKEN_INVALIDO, type EscopoApi } from '../models/tokenApi.model.js';
import { autenticar } from '../services/tokenApi.service.js';
import { agora, enviar, erro } from '../utils/resposta.js';

// W03 (US-014): autenticacao da API REST externa (/api/v1), separada da sessao dos usuarios.
// So token de API (prefixo blt_api_) entra aqui; o JWT da sessao e recusado (e o token de API e
// recusado pelo exigeToken das demais rotas: outra chave, outro formato). As rotas /api/v1 sao
// declaradas com `exigeTokenApi` + `exigeEscopo(...)`, no lugar de exigeToken + exigePerfil.

export type RequestComTokenApi = Request & { tokenApi?: { id: string; escopos: string[] } };

/**
 * 401 da API externa: o corpo que o DRS define ({ error, code }) junto com o envelope de erro
 * da API (status, mensagem, codigoErro), para o cliente que ja le o envelope. Sempre o mesmo,
 * qualquer que seja o motivo (ausente, formato, assinatura, expirado, revogado): nao ajuda quem
 * testa tokens.
 */
function tokenInvalido(res: Response): void {
  res.set('WWW-Authenticate', 'Bearer realm="baluarte-api-v1"');
  enviar(res, 401, {
    error: MENSAGEM_TOKEN_INVALIDO,
    code: 401,
    status: 'erro',
    mensagem: MENSAGEM_TOKEN_INVALIDO,
    codigoErro: CODIGO_TOKEN_INVALIDO,
    timestamp: agora(),
  });
}

/** Exige um token de API valido, nao revogado, nao expirado e dentro do limite por minuto. */
export function exigeTokenApi(req: Request, res: Response, next: NextFunction): void {
  // Nada da API externa fica em cache de proxy ou navegador (inclusive o erro).
  res.set('Cache-Control', 'no-store');
  autenticar(req.headers['authorization'], { endpoint: `${req.method} ${req.baseUrl}${req.path}`.slice(0, 200), ip: req.ip ?? 'desconhecido' })
    .then((r) => {
      if (r.situacao === 'invalido') return tokenInvalido(res);
      if (r.situacao === 'limite') {
        res.set('Retry-After', String(Math.ceil(JANELA_LIMITE_MS / 1000)));
        return erro(res, 429, 'Limite de requisições do token excedido. Tente novamente em instantes.', 'LIMITE_TOKEN_API');
      }
      (req as RequestComTokenApi).tokenApi = { id: r.id, escopos: r.escopos };
      next();
    })
    .catch((e) => {
      console.error('[token-api] falha ao autenticar', e);
      erro(res, 500, 'Erro interno no servidor', 'ERRO_INTERNO');
    });
}

/** Exige que o token autenticado tenha o escopo da rota (403 ESCOPO_INSUFICIENTE). */
export function exigeEscopo(escopo: EscopoApi) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!(req as RequestComTokenApi).tokenApi?.escopos.includes(escopo))
      return erro(res, 403, `O token não tem o escopo "${escopo}"`, 'ESCOPO_INSUFICIENTE');
    next();
  };
}
