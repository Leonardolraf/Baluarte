import type { Router } from 'express';
import * as tokenApiController from '../controllers/tokenApi.controller.js';
import { exigePerfil, exigeToken } from '../middlewares/auth.middleware.js';
import { wrap } from '../utils/resposta.js';

// W03 (US-014): gerenciamento dos tokens da API externa, so Administrador (sessao normal).
export function rotasTokensApi(r: Router) {
  r.post('/tokens-api', exigeToken, exigePerfil('Administrador'), wrap(tokenApiController.emitir));
  r.get('/tokens-api', exigeToken, exigePerfil('Administrador'), wrap(tokenApiController.listar));
  r.delete('/tokens-api/:id', exigeToken, exigePerfil('Administrador'), wrap(tokenApiController.revogar));
}
