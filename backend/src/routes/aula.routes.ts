import type { Router } from 'express';
import * as aulaController from '../controllers/aula.controller.js';
import { exigePerfil, exigeTokenAulas } from '../middlewares/auth.middleware.js';
import { wrap } from '../utils/resposta.js';

// Plataforma publica de videoaulas (#12). As UNICAS rotas, alem de logout, renovacao e /me, que
// aceitam o perfil Aluno (exigeTokenAulas; as demais recusam o Aluno em exigeSessao). Leitura e
// progresso: Aluno e os tres perfis internos. Gestao das aulas: so o Administrador. O cadastro
// aberto e publico e cria sempre um Aluno Pendente. Sem upload de video: a aula guarda so a URL.
export function rotasAulas(r: Router) {
  r.post('/aulas/cadastro', wrap(aulaController.cadastrarAluno));
  r.get('/aulas', exigeTokenAulas, exigePerfil('Aluno', 'Administrador', 'Analista', 'Colaborador'), wrap(aulaController.listar));
  r.post('/aulas', exigeTokenAulas, exigePerfil('Administrador'), wrap(aulaController.criar));
  r.get('/aulas/:id', exigeTokenAulas, exigePerfil('Aluno', 'Administrador', 'Analista', 'Colaborador'), wrap(aulaController.ver));
  r.patch('/aulas/:id', exigeTokenAulas, exigePerfil('Administrador'), wrap(aulaController.atualizar));
  r.delete('/aulas/:id', exigeTokenAulas, exigePerfil('Administrador'), wrap(aulaController.excluir));
  r.post('/aulas/:id/concluir', exigeTokenAulas, exigePerfil('Aluno', 'Administrador', 'Analista', 'Colaborador'), wrap(aulaController.concluir));
  r.delete('/aulas/:id/concluir', exigeTokenAulas, exigePerfil('Aluno', 'Administrador', 'Analista', 'Colaborador'), wrap(aulaController.desmarcar));
}
