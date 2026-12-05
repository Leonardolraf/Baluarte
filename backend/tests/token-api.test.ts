// W03 (US-014, RF15): API REST externa com token de acesso, pela API. O Administrador gera o
// token (POST /tokens-api), que aparece uma vez; o banco guarda so o hash; o sistema externo le
// /api/v1/* com Authorization: Bearer; a revogacao vale na requisicao seguinte; criacao, uso,
// recusa e revogacao ficam na auditoria. Banco isolado por arquivo (helpers.ts). Os ataques
// (sessao no lugar do token, falsificacao, rajada) ficam em tests/seguranca/token-api-ataques.test.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, ANALISTA, SENHA_CONTA, chamar, criarUsuario, encerrarServidor, esperaErro, iniciarServidor, login, prepararBanco } from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { ESCOPOS_API, MAXIMO_TOKENS_ATIVOS, MENSAGEM_TOKEN_INVALIDO, tokenApiHash } = await import('../src/models/tokenApi.model.js');

let admin = '';
let analista = '';
let colaborador = '';

async function gerar(body: Record<string, unknown>, token = admin) {
  return chamar('POST', '/tokens-api', { token, body });
}

/** Gera um token valido e devolve o token em claro e o id. */
async function novoToken(escopos: string[] = [...ESCOPOS_API], descricao = 'Integração SIEM') {
  const r = await gerar({ descricao, escopos });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { token: r.body.dados.token as string, id: r.body.dados.id as string };
}

/** Ultimos registros de auditoria de uma acao, mais recentes primeiro. */
function auditoria(acao: string) {
  return prisma.auditLog.findMany({ where: { acao }, orderBy: { sequencia: 'desc' } });
}

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  const c = await criarUsuario(admin, 'Colaborador', 'colab-api');
  colaborador = await login(c.email, SENHA_CONTA);
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

describe('geração do token (cenário 1)', () => {
  it('201: o token sai uma vez, com prefixo blt_api_ e formato JWT; o banco guarda só o hash', async () => {
    const r = await gerar({ descricao: 'Integração SIEM', escopos: ['vulnerabilidades', 'dashboard'], validadeDias: 30 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.mensagem, 'Salve este token agora. Ele não será exibido novamente por segurança.');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const { token, id, finalToken, descricao, escopos, expiraEm, criadoEm } = r.body.dados;
    assert.match(token, /^blt_api_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.equal(finalToken, token.slice(-8));
    assert.equal(descricao, 'Integração SIEM');
    assert.deepEqual(escopos, ['vulnerabilidades', 'dashboard']);
    assert.equal(new Date(expiraEm).getTime() - new Date(criadoEm).getTime(), 30 * 24 * 60 * 60 * 1000);

    const linha = await prisma.apiToken.findUniqueOrThrow({ where: { id } });
    assert.equal(linha.tokenHash, tokenApiHash(token));
    assert.notEqual(linha.tokenHash, token);
    const textoDaLinha = JSON.stringify(linha);
    assert.ok(!textoDaLinha.includes(token.slice(8, 40)), 'nenhum pedaço do token em claro no banco além do final');
  });

  it('o JWT carrega jti = id, aud e iss próprios e exp = validade (sem dado pessoal)', async () => {
    const { token, id } = await novoToken(['ativos']);
    const payload = JSON.parse(Buffer.from(token.slice(8).split('.')[1], 'base64url').toString('utf8'));
    assert.equal(payload.jti, id);
    assert.equal(payload.aud, 'baluarte-api-v1');
    assert.equal(payload.iss, 'baluarte');
    assert.deepEqual(payload.escopos, ['ativos']);
    assert.equal(payload.exp - payload.iat, 90 * 24 * 60 * 60, 'validade padrão de 90 dias');
    assert.equal(payload.email, undefined);
    assert.equal(payload.idUsuario, undefined);
  });

  it('a lista mostra descrição, criação, último uso, expiração e estado, nunca o token nem o hash', async () => {
    const { token, id } = await novoToken(['ativos'], 'Planilha de ativos');
    const r = await chamar('GET', '/tokens-api', { token: admin });
    assert.equal(r.status, 200);
    const item = r.body.dados.find((t: { id: string }) => t.id === id);
    assert.ok(item);
    assert.equal(item.descricao, 'Planilha de ativos');
    assert.equal(item.estado, 'ativo');
    assert.equal(item.ultimoUsoEm, null);
    assert.ok(item.criadoEm && item.expiraEm);
    assert.equal(item.finalToken, token.slice(-8));
    assert.equal(item.tokenHash, undefined);
    assert.ok(!JSON.stringify(r.body).includes(token), 'o token em claro não volta na lista');
    assert.ok(r.body.resumo.total >= 1);
  });

  it('a geração vai para a auditoria com o final do token, sem o token inteiro', async () => {
    const { token, id } = await novoToken(['campanhas'], 'Auditoria da criação');
    const [reg] = await auditoria('CRIAR_TOKEN_API');
    assert.ok(reg.detalhe!.includes(`token=…${token.slice(-8)}`));
    assert.ok(reg.detalhe!.includes(`id=${id}`));
    assert.ok(reg.detalhe!.includes('descrição=Auditoria da criação'));
    assert.ok(!reg.detalhe!.includes(token));
    assert.ok(reg.usuarioId, 'autor = o Administrador que gerou');
  });

  it('validação da entrada: descrição, escopos e validade', async () => {
    esperaErro(await gerar({ escopos: ['ativos'] }), 400, 'DESCRICAO_INVALIDA');
    esperaErro(await gerar({ descricao: '   ', escopos: ['ativos'] }), 400, 'DESCRICAO_INVALIDA');
    esperaErro(await gerar({ descricao: 'x'.repeat(101), escopos: ['ativos'] }), 400, 'DESCRICAO_INVALIDA');
    esperaErro(await gerar({ descricao: 'ok' }), 400, 'ESCOPOS_INVALIDOS');
    esperaErro(await gerar({ descricao: 'ok', escopos: [] }), 400, 'ESCOPOS_INVALIDOS');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['usuarios'] }), 400, 'ESCOPOS_INVALIDOS');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['ativos', 'ativos'] }), 400, 'ESCOPOS_INVALIDOS');
    esperaErro(await gerar({ descricao: 'ok', escopos: 'ativos' }), 400, 'ESCOPOS_INVALIDOS');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['ativos'], validadeDias: 0 }), 400, 'VALIDADE_INVALIDA');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['ativos'], validadeDias: 366 }), 400, 'VALIDADE_INVALIDA');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['ativos'], validadeDias: 1.5 }), 400, 'VALIDADE_INVALIDA');
    esperaErro(await gerar({ descricao: 'ok', escopos: ['ativos'], validadeDias: '30' }), 400, 'VALIDADE_INVALIDA');
  });

  it('RBAC: só o Administrador gerencia tokens (Analista e Colaborador 403; sem sessão 401)', async () => {
    for (const t of [analista, colaborador]) {
      esperaErro(await gerar({ descricao: 'x', escopos: ['ativos'] }, t), 403, 'PERFIL_SEM_PERMISSAO');
      esperaErro(await chamar('GET', '/tokens-api', { token: t }), 403, 'PERFIL_SEM_PERMISSAO');
      esperaErro(await chamar('DELETE', '/tokens-api/qualquer', { token: t }), 403, 'PERFIL_SEM_PERMISSAO');
    }
    esperaErro(await chamar('GET', '/tokens-api'), 401, 'TOKEN_AUSENTE');
  });
});

describe('autenticação de sistema externo (cenário 2)', () => {
  it('cada rota devolve os dados no envelope da API, com o escopo certo', async () => {
    const { token } = await novoToken();
    const vul = await chamar('GET', '/v1/vulnerabilidades?tamanho=5', { token });
    assert.equal(vul.status, 200, JSON.stringify(vul.body));
    assert.equal(vul.body.status, 'sucesso');
    assert.ok(Array.isArray(vul.body.dados));
    assert.equal(vul.body.resumo.tamanho, 5);
    assert.equal(vul.headers.get('cache-control'), 'no-store');

    const ativos = await chamar('GET', '/v1/ativos', { token });
    assert.equal(ativos.status, 200);
    assert.ok(Array.isArray(ativos.body.dados));

    const painel = await chamar('GET', '/v1/dashboard', { token });
    assert.equal(painel.status, 200);
    assert.equal(typeof painel.body.dados.kpis.vulnerabilidadesAbertas, 'number', 'visão dos operadores, não a do Colaborador');
    assert.ok(painel.body.dados.distribuicaoSeveridade);

    const camp = await chamar('GET', '/v1/campanhas', { token });
    assert.equal(camp.status, 200);
    assert.ok(Array.isArray(camp.body.dados));
    assert.ok(camp.body.resumo);
  });

  it('os mesmos dados que o painel do Analista mostra (vulnerabilidades e ativos)', async () => {
    const { token } = await novoToken(['vulnerabilidades', 'ativos']);
    const externo = await chamar('GET', '/v1/vulnerabilidades?ordenar=cvss&direcao=desc', { token });
    const painel = await chamar('GET', '/vulnerabilidades?ordenar=cvss&direcao=desc', { token: analista });
    assert.deepEqual(externo.body.dados, painel.body.dados);
    assert.deepEqual(externo.body.resumo, painel.body.resumo);
    const a1 = await chamar('GET', '/v1/ativos', { token });
    const a2 = await chamar('GET', '/assets', { token: analista });
    assert.deepEqual(a1.body.dados, a2.body.dados);
  });

  it('filtros inválidos têm o mesmo 400 da lista do painel', async () => {
    const { token } = await novoToken(['vulnerabilidades']);
    esperaErro(await chamar('GET', '/v1/vulnerabilidades?severidade=gravissima', { token }), 400, 'SEVERIDADE_INVALIDA');
    esperaErro(await chamar('GET', '/v1/vulnerabilidades?tamanho=101', { token }), 400, 'TAMANHO_INVALIDO');
    esperaErro(await chamar('GET', '/v1/vulnerabilidades?ativoId=nao-existe', { token }), 404, 'ATIVO_NAO_ENCONTRADO');
  });

  it('escopo que o token não tem: 403 ESCOPO_INSUFICIENTE, sem dados', async () => {
    const { token } = await novoToken(['ativos']);
    for (const rota of ['/v1/vulnerabilidades', '/v1/dashboard', '/v1/campanhas']) {
      const r = await chamar('GET', rota, { token });
      esperaErro(r, 403, 'ESCOPO_INSUFICIENTE');
      assert.equal(r.body.dados, undefined);
    }
  });

  it('o acesso vai para a auditoria com o final do token, o endpoint e o IP; o último uso aparece na lista', async () => {
    const { token, id } = await novoToken(['dashboard'], 'Uso auditado');
    const r = await chamar('GET', '/v1/dashboard', { token });
    assert.equal(r.status, 200);
    const [reg] = await auditoria('USAR_TOKEN_API');
    assert.ok(reg.detalhe!.includes(`token=…${token.slice(-8)}`), reg.detalhe!);
    assert.ok(reg.detalhe!.includes(`id=${id}`));
    assert.ok(reg.detalhe!.includes('endpoint=GET /api/v1/dashboard'), reg.detalhe!);
    assert.match(reg.detalhe!, /ip=\S+/);
    assert.ok(!reg.detalhe!.includes(token));
    assert.ok(reg.timestamp);

    const lista = await chamar('GET', '/tokens-api', { token: admin });
    const item = lista.body.dados.find((t: { id: string }) => t.id === id);
    assert.ok(item.ultimoUsoEm, 'data de último uso preenchida');
  });

  it('a API externa é só leitura: escrita em /v1 não existe', async () => {
    const { token } = await novoToken();
    for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      esperaErro(await chamar(m, '/v1/vulnerabilidades', { token, body: {} }), 404, 'ROTA_NAO_ENCONTRADA');
    }
  });
});

describe('token inválido ou expirado (cenário 3)', () => {
  const esperaRecusa = (r: { status: number; body: any; headers: Headers }) => {
    assert.equal(r.status, 401, JSON.stringify(r.body));
    assert.equal(r.body.error, MENSAGEM_TOKEN_INVALIDO);
    assert.equal(r.body.code, 401);
    assert.equal(r.body.codigoErro, 'TOKEN_API_INVALIDO');
    assert.equal(r.body.dados, undefined, 'nenhum dado da plataforma');
    assert.match(r.headers.get('www-authenticate') ?? '', /^Bearer/);
  };

  it('ausente, malformado ou desconhecido: 401 com o corpo do DRS', async () => {
    esperaRecusa(await chamar('GET', '/v1/vulnerabilidades'));
    esperaRecusa(await chamar('GET', '/v1/vulnerabilidades', { token: 'qualquer-coisa' }));
    esperaRecusa(await chamar('GET', '/v1/vulnerabilidades', { token: 'blt_api_nao.e.jwt' }));
    esperaRecusa(await chamar('GET', '/v1/vulnerabilidades', { headers: { Authorization: 'Basic YWRtaW46YWRtaW4=' } }));
  });

  it('expirado no banco: 401, e a recusa vai para a auditoria com o motivo', async () => {
    const { token, id } = await novoToken(['ativos'], 'Vai expirar');
    assert.equal((await chamar('GET', '/v1/ativos', { token })).status, 200);
    // Coloca a expiracao no passado (criadoEm tambem, pela CHECK expiraEm > criadoEm).
    await prisma.apiToken.update({ where: { id }, data: { criadoEm: new Date(Date.now() - 2 * 864e5), expiraEm: new Date(Date.now() - 1000) } });
    esperaRecusa(await chamar('GET', '/v1/ativos', { token }));
    const [reg] = await auditoria('TOKEN_API_RECUSADO');
    assert.ok(reg.detalhe!.includes('motivo=DESCONHECIDO_OU_REVOGADO'), reg.detalhe!);
    assert.ok(reg.detalhe!.includes(`token=…${token.slice(-8)}`));
    assert.ok(reg.detalhe!.includes('endpoint=GET /api/v1/ativos'));

    const lista = await chamar('GET', '/tokens-api', { token: admin });
    assert.equal(lista.body.dados.find((t: { id: string }) => t.id === id).estado, 'expirado');
  });
});

describe('revogação (cenário 4)', () => {
  it('revoga na hora: a próxima requisição é 401; a lista mostra revogado; auditado', async () => {
    const { token, id } = await novoToken(['ativos'], 'Para revogar');
    assert.equal((await chamar('GET', '/v1/ativos', { token })).status, 200);

    const r = await chamar('DELETE', `/tokens-api/${id}`, { token: admin });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.mensagem, 'Token revogado com sucesso. Integrações que o utilizavam deixarão de funcionar imediatamente.');

    const depois = await chamar('GET', '/v1/ativos', { token });
    assert.equal(depois.status, 401);
    assert.equal(depois.body.error, MENSAGEM_TOKEN_INVALIDO);

    const linha = await prisma.apiToken.findUniqueOrThrow({ where: { id } });
    assert.ok(linha.revogadoEm && linha.revogadoPorId);
    const lista = await chamar('GET', '/tokens-api', { token: admin });
    assert.equal(lista.body.dados.find((t: { id: string }) => t.id === id).estado, 'revogado');

    const [reg] = await auditoria('REVOGAR_TOKEN_API');
    assert.ok(reg.detalhe!.includes(`id=${id}`));
    assert.ok(reg.detalhe!.includes(`token=…${token.slice(-8)}`));
  });

  it('revogar de novo: 409; inexistente: 404; id malformado: 400', async () => {
    const { id } = await novoToken(['ativos']);
    assert.equal((await chamar('DELETE', `/tokens-api/${id}`, { token: admin })).status, 200);
    esperaErro(await chamar('DELETE', `/tokens-api/${id}`, { token: admin }), 409, 'TOKEN_API_JA_REVOGADO');
    esperaErro(await chamar('DELETE', '/tokens-api/nao-existe', { token: admin }), 404, 'TOKEN_API_NAO_ENCONTRADO');
    esperaErro(await chamar('DELETE', `/tokens-api/${encodeURIComponent('a b')}`, { token: admin }), 400, 'TOKEN_API_ID_INVALIDO');
  });
});

describe('teto de tokens ativos', () => {
  it(`no máximo ${MAXIMO_TOKENS_ATIVOS} ativos; revogado e expirado não contam`, async () => {
    const ativos = await prisma.apiToken.count({ where: { revogadoEm: null, expiraEm: { gt: new Date() } } });
    for (let i = ativos; i < MAXIMO_TOKENS_ATIVOS; i++) await novoToken(['ativos'], `teto ${i}`);
    const r = await gerar({ descricao: 'passou do teto', escopos: ['ativos'] });
    esperaErro(r, 409, 'LIMITE_TOKENS_ATIVOS');
    const qualquer = await prisma.apiToken.findFirstOrThrow({ where: { revogadoEm: null, expiraEm: { gt: new Date() } } });
    assert.equal((await chamar('DELETE', `/tokens-api/${qualquer.id}`, { token: admin })).status, 200);
    assert.equal((await gerar({ descricao: 'cabe de novo', escopos: ['ativos'] })).status, 201);
  });
});
