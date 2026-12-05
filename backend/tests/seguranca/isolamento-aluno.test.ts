// Pentest automatizado — ISOLAMENTO DA AREA PUBLICA DE AULAS (#12, OWASP A01/A04/A08).
//
// O perfil Aluno nasce do cadastro aberto, sem nenhuma verificacao alem do e-mail, entao precisa
// ficar fora de TODO o resto do sistema, que e ferramenta de seguranca com dado sensivel.
//
// Vetores cobertos:
//  - Percorre o roteador inteiro (apiRouter.stack) e chama CADA rota autenticada fora das aulas
//    com a sessao de um Aluno: toda uma responde 403 PERFIL_SEM_PERMISSAO. Rota nova entra sozinha
//    no teste; rota publica nova ou rota que aceite o Aluno faz o teste falhar ate ser revisada.
//  - A API externa (/v1, token proprio) recusa a sessao do Aluno com 401.
//  - Aluno nao vira interno pelo caminho do aviso de monitoramento (ciencia) nem por promocao.
//  - Mass assignment no cadastro: perfil, status, senha, departamento e id do corpo sao ignorados.
//  - Rajada paralela no cadastro: a reserva antes da operacao (DT09) segura o limite por e-mail
//    e o limite total da janela, sem passar nenhum pedido a mais.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN,
  chamar,
  criarAluno,
  emailUnico,
  encerrarServidor,
  esperaErro,
  iniciarServidor,
  login,
  prepararBanco,
  tokenDoEmail,
} from '../helpers.js';

prepararBanco(import.meta.url);
const { app } = await import('../../src/app.js');
const { prisma } = await import('../../src/config/db.js');
const { apiRouter } = await import('../../src/routes/index.js');
const { exigeSessao, exigeSessaoComAluno, exigeToken, exigeTokenAulas } = await import('../../src/middlewares/auth.middleware.js');
const { exigeTokenApi } = await import('../../src/middlewares/tokenApi.middleware.js');

/** As unicas rotas fora de /aulas que aceitam o Aluno: manter e encerrar a propria sessao. */
const ACEITAM_ALUNO = ['GET /me', 'POST /auth/logout', 'POST /auth/renovar'];

/** Rotas publicas (sem sessao): o Aluno nao ganha nada a mais nelas do que um anonimo. */
const PUBLICAS = [
  'GET /findings/classificacao',
  'GET /treinamentos/link/:token',
  'POST /agentes/osquery/config',
  'POST /agentes/osquery/enroll',
  'POST /agentes/osquery/logger',
  'POST /auth/link/verificar',
  'POST /auth/reset-password',
  'POST /auth/reset-password/confirm',
  'POST /aulas/cadastro',
  'POST /login',
  'POST /treinamentos/link/:token/concluir',
  'POST /treinamentos/link/:token/reportar',
  'POST /treinamentos/link/:token/submeter',
];

type Camada = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] } };
const rotas = (apiRouter.stack as Camada[])
  .filter((c) => c.route)
  .flatMap((c) =>
    Object.keys(c.route!.methods).map((m) => ({
      metodo: m.toUpperCase(),
      caminho: c.route!.path,
      chave: `${m.toUpperCase()} ${c.route!.path}`,
      handles: c.route!.stack.map((s) => s.handle),
    })),
  );

let aluno: { id: string; email: string; token: string };

before(async () => {
  await iniciarServidor(app);
  aluno = await criarAluno('iso');
});
after(async () => {
  delete process.env.AULAS_CADASTROS_POR_HORA;
  await encerrarServidor();
});

describe('isolamento: o Aluno só entra nas aulas', () => {
  it('a classificação das rotas está completa (rota nova pública ou que aceite o Aluno falha aqui)', () => {
    assert.ok(rotas.length > 60, `poucas rotas lidas: ${rotas.length}`);
    const publicas = rotas
      .filter((r) => ![exigeToken, exigeSessao, exigeSessaoComAluno, exigeTokenAulas, exigeTokenApi].some((m) => r.handles.includes(m)))
      .map((r) => r.chave)
      .sort();
    assert.deepEqual(publicas, [...PUBLICAS].sort());
    assert.deepEqual(rotas.filter((r) => r.handles.includes(exigeSessaoComAluno)).map((r) => r.chave).sort(), [...ACEITAM_ALUNO].sort());
    for (const r of rotas.filter((x) => x.handles.includes(exigeTokenAulas))) assert.match(r.caminho, /^\/aulas(\/|$)/, r.chave);
  });

  it('TODA rota com exigeToken ou exigeSessao responde 403 PERFIL_SEM_PERMISSAO ao Aluno', async () => {
    const alvo = rotas.filter((r) => r.handles.includes(exigeToken) || r.handles.includes(exigeSessao));
    assert.ok(alvo.length > 50, `poucas rotas protegidas: ${alvo.length}`);
    const falhas: string[] = [];
    for (const r of alvo) {
      const caminho = r.caminho.replace(/:[A-Za-z]+/g, 'x1');
      const res = await chamar(r.metodo, caminho, { token: aluno.token, body: r.metodo === 'GET' ? undefined : {} });
      if (res.status !== 403 || res.body.codigoErro !== 'PERFIL_SEM_PERMISSAO') falhas.push(`${r.chave} -> ${res.status} ${res.body.codigoErro}`);
    }
    assert.deepEqual(falhas, []);
  });

  it('a API externa (/v1) não aceita a sessão do Aluno', async () => {
    const v1 = rotas.filter((r) => r.handles.includes(exigeTokenApi));
    assert.ok(v1.length > 0);
    for (const r of v1) {
      const res = await chamar(r.metodo, r.caminho.replace(/:[A-Za-z]+/g, 'x1'), { token: aluno.token });
      assert.equal(res.status, 401, `${r.chave} -> ${res.status}`);
    }
  });

  it('as rotas de aulas e as três de sessão aceitam o Aluno', async () => {
    assert.equal((await chamar('GET', '/aulas', { token: aluno.token })).status, 200);
    assert.equal((await chamar('GET', '/me', { token: aluno.token })).status, 200);
    const renovado = await chamar('POST', '/auth/renovar', { token: aluno.token });
    assert.equal(renovado.status, 200, JSON.stringify(renovado.body));
  });

  it('dar ciência do aviso não abre nada: a própria rota da ciência recusa o Aluno', async () => {
    esperaErro(await chamar('POST', '/monitoramento/ciencia', { token: aluno.token, body: { versao: 'qualquer' } }), 403, 'PERFIL_SEM_PERMISSAO');
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: aluno.id } }), 0);
  });

  it('mesmo com ciência gravada direto no banco, o Aluno continua barrado (o perfil decide, não a ciência)', async () => {
    const { VERSAO_AVISO } = await import('../../src/models/avisoMonitoramento.model.js');
    await prisma.monitoringAcknowledgement.create({ data: { userId: aluno.id, versao: VERSAO_AVISO } });
    esperaErro(await chamar('GET', '/dashboard', { token: aluno.token }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('GET', '/vulnerabilidades', { token: aluno.token }), 403, 'PERFIL_SEM_PERMISSAO');
    await prisma.monitoringAcknowledgement.deleteMany({ where: { userId: aluno.id } });
  });

  it('o perfil vem do banco a cada requisição: Aluno inativado perde as aulas na hora', async () => {
    const outro = await criarAluno('iso-inativo');
    await prisma.user.update({ where: { id: outro.id }, data: { status: 'Inativo' } });
    esperaErro(await chamar('GET', '/aulas', { token: outro.token }), 401, 'USUARIO_INATIVO');
  });
});

describe('cadastro aberto: mass assignment', () => {
  it('perfil, status, senha, departamento e id enviados no corpo são ignorados', async () => {
    const email = emailUnico('massa');
    const r = await chamar('POST', '/aulas/cadastro', {
      body: {
        nome: 'Invasor', email, perfil: 'Administrador', status: 'Ativo', senha: 'Admin@123', senhaHash: 'x',
        departamento: 'TI', departmentId: 'dep', id: 'user-admin-forjado', termosAceitosEm: new Date().toISOString(),
      },
    });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const conta = await prisma.user.findUnique({ where: { email } });
    assert.equal(conta!.perfil, 'Aluno');
    assert.equal(conta!.status, 'Pendente');
    assert.equal(conta!.departmentId, null);
    assert.notEqual(conta!.id, 'user-admin-forjado');
    // A senha do corpo nao vale: a conta pendente nao entra, com ela nem com nenhuma outra.
    assert.notEqual((await chamar('POST', '/login', { body: { email, senha: 'Admin@123' } })).status, 200);
  });

  it('o cadastro não toca em conta interna com o mesmo e-mail (nem perfil nem senha)', async () => {
    const antes = await prisma.user.findUnique({ where: { email: ADMIN.email } });
    const r = await chamar('POST', '/aulas/cadastro', { body: { nome: 'X', email: ADMIN.email.toUpperCase(), perfil: 'Aluno' } });
    assert.equal(r.status, 202);
    const depois = await prisma.user.findUnique({ where: { email: ADMIN.email } });
    assert.equal(depois!.perfil, 'Administrador');
    assert.equal(depois!.senhaHash, antes!.senhaHash);
    assert.equal(await tokenDoEmail(ADMIN.email, 'aulas/confirmar'), null);
    await login(ADMIN.email, ADMIN.senha);
  });
});

describe('cadastro aberto: rajada paralela (DT09)', () => {
  it('10 pedidos simultâneos do mesmo e-mail: passam exatamente 3, os outros 7 são 429 e há uma conta só', async () => {
    const email = emailUnico('rajada');
    const rs = await Promise.all(Array.from({ length: 10 }, () => chamar('POST', '/aulas/cadastro', { body: { nome: 'R', email } })));
    assert.equal(rs.filter((r) => r.status === 202).length, 3, JSON.stringify(rs.map((r) => r.status)));
    for (const r of rs.filter((x) => x.status !== 202)) esperaErro(r, 429, 'LIMITE_CADASTRO');
    assert.equal(await prisma.user.count({ where: { email } }), 1);
    assert.equal(await prisma.cadastroAlunoPedido.count({ where: { email } }), 3);
  });

  it('limite total da janela: com teto 5, 12 e-mails diferentes em paralelo criam exatamente 5 contas', async () => {
    await prisma.cadastroAlunoPedido.deleteMany({});
    process.env.AULAS_CADASTROS_POR_HORA = '5';
    const emails = Array.from({ length: 12 }, () => emailUnico('teto'));
    const rs = await Promise.all(emails.map((email) => chamar('POST', '/aulas/cadastro', { body: { nome: 'T', email } })));
    assert.equal(rs.filter((r) => r.status === 202).length, 5, JSON.stringify(rs.map((r) => r.status)));
    assert.equal(rs.filter((r) => r.status === 429).length, 7);
    assert.equal(await prisma.user.count({ where: { email: { in: emails } } }), 5);
    delete process.env.AULAS_CADASTROS_POR_HORA;
  });

  it('pedidos de fora da janela são podados no pedido seguinte', async () => {
    await prisma.cadastroAlunoPedido.create({ data: { id: 'velho', email: 'velho@empresa.com', criadoEm: new Date(Date.now() - 2 * 3600_000) } });
    assert.equal((await chamar('POST', '/aulas/cadastro', { body: { nome: 'P', email: emailUnico('poda') } })).status, 202);
    assert.equal(await prisma.cadastroAlunoPedido.count({ where: { id: 'velho' } }), 0);
  });
});
