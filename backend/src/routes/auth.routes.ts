import type { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';
import { exigeSessaoComAluno, exigeToken } from '../middlewares/auth.middleware.js';
import { wrap } from '../utils/resposta.js';

// Rotas de autenticacao e conta: login (contrato N2 AT1), troca e redefinicao de senha,
// verificacao do link, logout, renovacao da sessao e a politica de seguranca publicada.
// Logout e renovacao usam exigeSessao: valem tambem para quem ainda nao deu ciencia do aviso de
// monitoramento (gate exigeCienciaAviso, ver middlewares/auth.middleware.ts) e para o perfil
// Aluno da area de aulas (#12), que nao entra em nenhuma outra rota daqui.
export function rotasAuth(r: Router) {
  r.post('/login', wrap(authController.login));
  r.post('/auth/change-password', exigeToken, wrap(authController.trocarSenha));
  r.post('/auth/reset-password', wrap(authController.solicitarRedefinicao));
  r.post('/auth/reset-password/confirm', wrap(authController.confirmarRedefinicao));
  r.post('/auth/link/verificar', wrap(authController.verificarLink));
  r.post('/auth/logout', exigeSessaoComAluno, wrap(authController.logout));
  r.post('/auth/renovar', exigeSessaoComAluno, wrap(authController.renovar));
  r.get('/configuracoes/seguranca', exigeToken, wrap(authController.politicaSeguranca));
}
