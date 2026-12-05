import type { Router } from 'express';
import * as alertaController from '../controllers/alerta.controller.js';
import { exigePerfil, exigeToken } from '../middlewares/auth.middleware.js';
import { OPERADORES } from '../models/dominio.model.js';
import { wrap } from '../utils/resposta.js';

// Alertas automaticos (W04, US-013), so Administrador e Analista; cada um ve as proprias regras.
// /alertas/disparos (o sino) vem antes de /alertas/:id.
export function rotasAlertas(r: Router) {
  r.get('/alertas', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.listar));
  r.post('/alertas', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.criar));
  r.get('/alertas/disparos', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.disparos));
  r.post('/alertas/disparos/lidos', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.marcarLidos));
  r.patch('/alertas/:id', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.alterar));
  r.delete('/alertas/:id', exigeToken, exigePerfil(...OPERADORES), wrap(alertaController.excluir));
}
