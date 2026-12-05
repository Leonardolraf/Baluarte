import type { Router } from 'express';
import * as apiExternaController from '../controllers/apiExterna.controller.js';
import { exigeEscopo, exigeTokenApi } from '../middlewares/tokenApi.middleware.js';
import { wrap } from '../utils/resposta.js';

// W03 (US-014, RF15): API REST externa, so leitura, por token de API (Authorization: Bearer
// blt_api_...), nunca pela sessao. Cada rota exige o escopo dela. Documentada em
// docs/api-externa.openapi.json (tests/unidade/api-externa-openapi.test.ts confere que toda rota
// /v1 esta la).
export function rotasApiExterna(r: Router) {
  r.get('/v1/vulnerabilidades', exigeTokenApi, exigeEscopo('vulnerabilidades'), wrap(apiExternaController.vulnerabilidades));
  r.get('/v1/ativos', exigeTokenApi, exigeEscopo('ativos'), wrap(apiExternaController.ativos));
  r.get('/v1/dashboard', exigeTokenApi, exigeEscopo('dashboard'), wrap(apiExternaController.dashboard));
  r.get('/v1/campanhas', exigeTokenApi, exigeEscopo('campanhas'), wrap(apiExternaController.campanhas));
}
