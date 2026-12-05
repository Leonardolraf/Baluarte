import type { Router } from 'express';
import * as varreduraController from '../controllers/varredura.controller.js';
import { exigePerfil, exigeToken } from '../middlewares/auth.middleware.js';
import { OPERADORES } from '../models/dominio.model.js';
import { wrap } from '../utils/resposta.js';

// Rotas de varredura. POST /scans e do contrato N2 AT1.
export function rotasVarreduras(r: Router) {
  r.post('/scans', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.iniciar));
  r.get('/scans', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.listar));
  // W01: antes de /scans/:id ("configuracao" nao e id).
  r.get('/scans/configuracao', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.configuracao));
  r.get('/scans/:id', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.detalhe));
  // W09: cancelar a varredura em curso e repetir a encerrada.
  r.post('/scans/:id/cancelar', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.cancelar));
  r.post('/scans/:id/repetir', exigeToken, exigePerfil(...OPERADORES), wrap(varreduraController.repetir));
}
