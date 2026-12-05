// Integracao da plataforma publica de videoaulas (#12): aulas de exemplo da migration, gestao pelo
// Administrador, progresso por pessoa, cadastro aberto com confirmacao de e-mail e a separacao
// entre a conta Aluno e o resto do sistema (gestao de usuarios, campanhas, aviso).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN,
  ANALISTA,
  chamar,
  criarAluno,
  criarUsuario,
  emailUnico,
  encerrarServidor,
  esperaErro,
  iniciarServidor,
  login,
  prepararBanco,
  SENHA_CONTA,
  tokenDoEmail,
} from './helpers.js';

prepararBanco(import.meta.url);
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { caixaDeSaida } = await import('../src/config/email.js');

let admin: string;
let analista: string;
let colaborador: string;
let aluno: { id: string; email: string; token: string };

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  const c = await criarUsuario(admin, 'Colaborador', 'aulas-colab');
  colaborador = await login(c.email, SENHA_CONTA);
  aluno = await criarAluno('aulas-aluno');
});
after(async () => {
  delete process.env.AULAS_CADASTRO_ABERTO;
  await encerrarServidor();
});

const auditoria = (acao: string) => prisma.auditLog.findMany({ where: { acao }, orderBy: { sequencia: 'asc' } });

describe('aulas de exemplo (migration)', () => {
  it('quatro aulas em ordem, com video do YouTube em modo sem cookies e a fonte citada', async () => {
    const r = await chamar('GET', '/aulas', { token: aluno.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const exemplos = r.body.dados.filter((a: any) => a.id.startsWith('aula-exemplo-'));
    assert.equal(exemplos.length, 4);
    assert.deepEqual(exemplos.map((a: any) => a.ordem), [1, 2, 3, 4]);
    for (const a of exemplos) {
      assert.equal(a.video.tipo, 'youtube');
      assert.match(a.video.url, /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}$/);
      assert.match(a.fonte, /NIC\.br/);
      assert.equal(a.concluida, false);
    }
    assert.equal(r.body.resumo.total, r.body.dados.length);
  });

  it('os perfis internos também leem as aulas', async () => {
    for (const token of [admin, analista, colaborador]) {
      const r = await chamar('GET', '/aulas/aula-exemplo-1', { token });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.dados.titulo, 'Links desconhecidos: pare antes de clicar');
    }
  });

  it('sem token: 401; id fora do formato: 400; inexistente: 404', async () => {
    esperaErro(await chamar('GET', '/aulas'), 401, 'TOKEN_AUSENTE');
    esperaErro(await chamar('GET', '/aulas/x%20y', { token: aluno.token }), 400, 'AULA_ID_INVALIDO');
    esperaErro(await chamar('GET', '/aulas/nao-existe', { token: aluno.token }), 404, 'AULA_NAO_ENCONTRADA');
  });
});

describe('gestão das aulas (Administrador)', () => {
  it('cria com URL do YouTube em qualquer formato aceito e grava a forma canônica', async () => {
    const r = await chamar('POST', '/aulas', {
      token: admin,
      body: { titulo: '  Aula nova ', descricao: 'Texto', videoUrl: 'https://youtu.be/KoimlJYKiHE', ordem: 50, fonte: '' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.dados.titulo, 'Aula nova');
    assert.deepEqual(r.body.dados.video, { tipo: 'youtube', url: 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE' });
    assert.equal(r.body.dados.fonte, null);
    const linha = await prisma.aula.findUnique({ where: { id: r.body.dados.id } });
    assert.equal(linha!.videoUrl, 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE');
    assert.ok((await auditoria('CRIAR_AULA')).some((a) => a.detalhe?.startsWith(r.body.dados.id)));
  });

  it('aceita Vimeo e arquivo estático; recusa http, javascript:, outro host e campos fora do limite', async () => {
    const base = { titulo: 'T', descricao: 'D', ordem: 60 };
    const vimeo = await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://vimeo.com/76979871' } });
    assert.equal(vimeo.status, 201, JSON.stringify(vimeo.body));
    assert.deepEqual(vimeo.body.dados.video, { tipo: 'vimeo', url: 'https://player.vimeo.com/video/76979871' });
    const arquivo = await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://cdn.exemplo.com/aulas/a1.mp4' } });
    assert.equal(arquivo.status, 201);
    assert.equal(arquivo.body.dados.video.tipo, 'arquivo');
    for (const videoUrl of [
      'http://youtu.be/KoimlJYKiHE',
      'javascript:alert(1)',
      'https://evil.example.com/embed/KoimlJYKiHE',
      'https://www.youtube.com/watch?v=curto',
      'https://user:senha@cdn.exemplo.com/a.mp4',
      'https://cdn.exemplo.com/a.mp4?x=1',
      'https://cdn.exemplo.com:8443/a.mp4',
    ]) {
      esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl } }), 400, 'VIDEO_INVALIDO');
    }
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', titulo: 'x'.repeat(121) } }), 400, 'TITULO_INVALIDO');
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', titulo: ' ' } }), 400, 'TITULO_OBRIGATORIO');
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', descricao: '' } }), 400, 'DESCRICAO_OBRIGATORIA');
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', descricao: 'd'.repeat(2001) } }), 400, 'DESCRICAO_INVALIDA');
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: '' } }), 400, 'VIDEO_OBRIGATORIO');
    for (const ordem of [0, 1.5, '3', 10001, null]) {
      esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', ordem } }), 400, 'ORDEM_INVALIDA');
    }
    esperaErro(await chamar('POST', '/aulas', { token: admin, body: { ...base, videoUrl: 'https://youtu.be/KoimlJYKiHE', fonte: 'f'.repeat(301) } }), 400, 'FONTE_INVALIDA');
  });

  it('edita só os campos enviados e exclui (o progresso cai junto)', async () => {
    const c = await chamar('POST', '/aulas', { token: admin, body: { titulo: 'Editar', descricao: 'D', videoUrl: 'https://youtu.be/KoimlJYKiHE', ordem: 70 } });
    const id = c.body.dados.id;
    esperaErro(await chamar('PATCH', `/aulas/${id}`, { token: admin, body: {} }), 400, 'NADA_A_ATUALIZAR');
    esperaErro(await chamar('PATCH', '/aulas/nao-existe', { token: admin, body: { titulo: 'X' } }), 404, 'AULA_NAO_ENCONTRADA');
    const p = await chamar('PATCH', `/aulas/${id}`, { token: admin, body: { titulo: 'Editada', fonte: 'Fonte X', perfil: 'ignorado' } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.dados.titulo, 'Editada');
    assert.equal(p.body.dados.descricao, 'D');
    assert.equal(p.body.dados.fonte, 'Fonte X');
    const sem = await chamar('PATCH', `/aulas/${id}`, { token: admin, body: { fonte: null, videoUrl: 'https://www.youtube.com/watch?v=WCtw4hBC1F4' } });
    assert.equal(sem.body.dados.fonte, null);
    assert.equal(sem.body.dados.video.url, 'https://www.youtube-nocookie.com/embed/WCtw4hBC1F4');
    esperaErro(await chamar('PATCH', `/aulas/${id}`, { token: admin, body: { videoUrl: 'https://evil.example.com/x' } }), 400, 'VIDEO_INVALIDO');

    assert.equal((await chamar('POST', `/aulas/${id}/concluir`, { token: aluno.token })).status, 201);
    const d = await chamar('DELETE', `/aulas/${id}`, { token: admin });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(await prisma.aulaProgresso.count({ where: { aulaId: id } }), 0);
    esperaErro(await chamar('DELETE', `/aulas/${id}`, { token: admin }), 404, 'AULA_NAO_ENCONTRADA');
    assert.ok((await auditoria('ATUALIZAR_AULA')).length >= 2);
    assert.ok((await auditoria('EXCLUIR_AULA')).some((a) => a.detalhe?.startsWith(id)));
  });

  it('só o Administrador gerencia: Analista, Colaborador e Aluno recebem 403', async () => {
    for (const token of [analista, colaborador, aluno.token]) {
      esperaErro(await chamar('POST', '/aulas', { token, body: { titulo: 'T', descricao: 'D', videoUrl: 'https://youtu.be/KoimlJYKiHE', ordem: 1 } }), 403, 'PERFIL_SEM_PERMISSAO');
      esperaErro(await chamar('PATCH', '/aulas/aula-exemplo-1', { token, body: { titulo: 'X' } }), 403, 'PERFIL_SEM_PERMISSAO');
      esperaErro(await chamar('DELETE', '/aulas/aula-exemplo-1', { token }), 403, 'PERFIL_SEM_PERMISSAO');
    }
  });
});

describe('progresso por pessoa', () => {
  it('concluir é idempotente (201 e depois 200), é só de quem marcou e pode ser desfeito', async () => {
    const outro = await criarAluno('aulas-outro');
    const r1 = await chamar('POST', '/aulas/aula-exemplo-2/concluir', { token: aluno.token });
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    assert.equal(r1.body.dados.concluida, true);
    assert.ok(r1.body.dados.concluidaEm);
    assert.equal((await chamar('POST', '/aulas/aula-exemplo-2/concluir', { token: aluno.token })).status, 200);
    assert.equal(await prisma.aulaProgresso.count({ where: { userId: aluno.id, aulaId: 'aula-exemplo-2' } }), 1);

    const lista = await chamar('GET', '/aulas', { token: aluno.token });
    assert.equal(lista.body.resumo.concluidas, 1);
    const doOutro = await chamar('GET', '/aulas/aula-exemplo-2', { token: outro.token });
    assert.equal(doOutro.body.dados.concluida, false);

    const d = await chamar('DELETE', '/aulas/aula-exemplo-2/concluir', { token: aluno.token });
    assert.equal(d.status, 200);
    assert.equal(d.body.dados.concluida, false);
    assert.equal((await chamar('DELETE', '/aulas/aula-exemplo-2/concluir', { token: aluno.token })).status, 200);
    const doAluno = caixaDeSaida.filter((m) => m.para.toLowerCase() === aluno.email.toLowerCase());
    assert.equal(doAluno.length, 1, JSON.stringify(doAluno.map((m) => m.assunto)));
    assert.equal((await auditoria('DESMARCAR_AULA')).filter((a) => a.usuarioId === aluno.id).length, 1);
    esperaErro(await chamar('POST', '/aulas/nao-existe/concluir', { token: aluno.token }), 404, 'AULA_NAO_ENCONTRADA');
    esperaErro(await chamar('DELETE', '/aulas/nao-existe/concluir', { token: aluno.token }), 404, 'AULA_NAO_ENCONTRADA');
  });

  it('perfil interno também registra o próprio progresso', async () => {
    const r = await chamar('POST', '/aulas/aula-exemplo-3/concluir', { token: colaborador });
    assert.equal(r.status, 201);
  });
});

describe('cadastro aberto', () => {
  it('cria Aluno Pendente, manda o link de confirmação e só ativa pelo link', async () => {
    const email = emailUnico('cadastro');
    const r = await chamar('POST', '/aulas/cadastro', { body: { nome: '  Maria  ', email: email.toUpperCase() } });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const conta = await prisma.user.findUnique({ where: { email } });
    assert.equal(conta!.perfil, 'Aluno');
    assert.equal(conta!.status, 'Pendente');
    assert.equal(conta!.nome, 'Maria');
    assert.equal(conta!.departmentId, null);
    const msg = caixaDeSaida.filter((m) => m.para.toLowerCase() === email).at(-1)!;
    assert.equal(msg.assunto, 'Baluarte Aulas: confirme seu e-mail');
    assert.match(msg.texto, /\/aulas\/confirmar\?token=[0-9a-f]{64}/);
    assert.match(msg.texto, /24 horas/);
    // Pendente nao entra por login.
    assert.notEqual((await chamar('POST', '/login', { body: { email, senha: SENHA_CONTA } })).status, 200);
    const token = (await tokenDoEmail(email, 'aulas/confirmar'))!;
    assert.equal((await chamar('POST', '/auth/reset-password/confirm', { body: { token, novaSenha: SENHA_CONTA } })).status, 200);
    assert.equal((await prisma.user.findUnique({ where: { email } }))!.status, 'Ativo');
    const sessao = await login(email, SENHA_CONTA);
    const me = await chamar('GET', '/me', { token: sessao });
    assert.equal(me.body.dados.perfil, 'Aluno');
    assert.equal(me.body.dados.cienciaAvisoPendente, false);
    assert.ok((await auditoria('CADASTRAR_ALUNO')).some((a) => a.usuarioId === conta!.id));
  });

  it('resposta idêntica para e-mail novo, Aluno pendente e conta interna existente (sem enumeração)', async () => {
    const novo = await chamar('POST', '/aulas/cadastro', { body: { nome: 'N', email: emailUnico('enum') } });
    const interno = await chamar('POST', '/aulas/cadastro', { body: { nome: 'N', email: ANALISTA.email } });
    const jaAluno = await chamar('POST', '/aulas/cadastro', { body: { nome: 'N', email: aluno.email } });
    for (const r of [novo, interno, jaAluno]) {
      assert.equal(r.status, 202);
      assert.equal(r.body.mensagem, novo.body.mensagem);
    }
    // A conta interna nao muda nem recebe e-mail; o Aluno ja ativo tambem nao.
    const analistaDb = await prisma.user.findUnique({ where: { email: ANALISTA.email } });
    assert.equal(analistaDb!.perfil, 'Analista');
    assert.equal(caixaDeSaida.filter((m) => m.para.toLowerCase() === ANALISTA.email && /Aulas/.test(m.assunto)).length, 0);
    assert.equal(caixaDeSaida.filter((m) => m.para.toLowerCase() === aluno.email.toLowerCase()).length, 1);
  });

  it('Aluno ainda pendente recebe um link novo, e o anterior deixa de valer', async () => {
    const email = emailUnico('reenvio');
    await chamar('POST', '/aulas/cadastro', { body: { nome: 'R', email } });
    const primeiro = await tokenDoEmail(email, 'aulas/confirmar');
    await chamar('POST', '/aulas/cadastro', { body: { nome: 'R', email } });
    const segundo = await tokenDoEmail(email, 'aulas/confirmar');
    assert.notEqual(primeiro, segundo);
    assert.equal((await chamar('POST', '/auth/link/verificar', { body: { token: primeiro } })).status, 400);
    assert.equal((await chamar('POST', '/auth/link/verificar', { body: { token: segundo } })).status, 200);
    assert.equal(await prisma.user.count({ where: { email } }), 1);
  });

  it('valida nome e e-mail; cadastro fechado responde 503 sem criar nada', async () => {
    esperaErro(await chamar('POST', '/aulas/cadastro', { body: { email: emailUnico('v') } }), 400, 'NOME_OBRIGATORIO');
    esperaErro(await chamar('POST', '/aulas/cadastro', { body: { nome: 'n'.repeat(101), email: emailUnico('v') } }), 400, 'NOME_INVALIDO');
    esperaErro(await chamar('POST', '/aulas/cadastro', { body: { nome: 'V', email: 'sem-arroba' } }), 400, 'EMAIL_INVALIDO');
    esperaErro(await chamar('POST', '/aulas/cadastro', { body: { nome: 'V', email: { $ne: 1 } } }), 400, 'EMAIL_INVALIDO');
    process.env.AULAS_CADASTRO_ABERTO = '0';
    const email = emailUnico('fechado');
    esperaErro(await chamar('POST', '/aulas/cadastro', { body: { nome: 'F', email } }), 503, 'CADASTRO_FECHADO');
    delete process.env.AULAS_CADASTRO_ABERTO;
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });
});

describe('a conta Aluno fica fora do resto do sistema', () => {
  it('não aparece na gestão de usuários e as rotas de usuário a tratam como inexistente', async () => {
    const lista = await chamar('GET', '/usuarios', { token: admin });
    assert.equal(lista.status, 200);
    assert.ok(!lista.body.dados.some((u: any) => u.perfil === 'Aluno'));
    esperaErro(await chamar('PATCH', `/users/${aluno.id}`, { token: admin, body: { status: 'Inativo' } }), 404, 'USUARIO_NAO_ENCONTRADO');
    esperaErro(await chamar('DELETE', `/users/${aluno.id}`, { token: admin }), 404, 'USUARIO_NAO_ENCONTRADO');
    esperaErro(await chamar('POST', `/users/${aluno.id}/convite`, { token: admin }), 404, 'USUARIO_NAO_ENCONTRADO');
    esperaErro(await chamar('POST', `/users/${aluno.id}/redefinir-senha`, { token: admin }), 404, 'USUARIO_NAO_ENCONTRADO');
  });

  it('o administrador não cria nem promove ninguém a Aluno (perfil fora de PERFIS)', async () => {
    esperaErro(await chamar('POST', '/users', { token: admin, body: { nome: 'X', email: emailUnico('adm'), perfil: 'Aluno' } }), 400, 'PERFIL_INVALIDO');
    const c = await criarUsuario(admin, 'Colaborador', 'promover', { cienciaAviso: false });
    esperaErro(await chamar('PATCH', `/users/${c.id}`, { token: admin, body: { perfil: 'Aluno' } }), 400, 'PERFIL_INVALIDO');
  });

  it('Aluno nunca é destinatário de campanha nem entra na contagem do aviso', async () => {
    const r = await chamar('POST', '/campaigns', { token: admin, body: { nome: 'C', template: 'urgencia', destinatarios: [aluno.email] } });
    esperaErro(r, 422, 'DESTINATARIO_NAO_CADASTRADO');
    const todos = await chamar('GET', '/campanhas/destinatarios?todos=1', { token: admin });
    assert.equal(todos.status, 200);
    assert.ok(!todos.body.dados.some((d: any) => d.email.toLowerCase() === aluno.email.toLowerCase()));
    const ciencias = await chamar('GET', '/monitoramento/ciencias', { token: admin });
    const internosSemCiencia = await prisma.user.count({
      where: { status: 'Ativo', perfil: { in: ['Administrador', 'Analista', 'Colaborador'] }, ciencias: { none: { versao: ciencias.body.resumo.versaoAtual } } },
    });
    assert.equal(ciencias.body.resumo.pendentesVersaoAtual, internosSemCiencia);
  });

  it('Aluno não é aceito como responsável por estação', async () => {
    const r = await chamar('POST', '/estacoes/vinculos', { token: admin, body: { nome: 'Estação', usuarioId: aluno.id } });
    esperaErro(r, 404, 'USUARIO_NAO_ENCONTRADO');
  });
});
