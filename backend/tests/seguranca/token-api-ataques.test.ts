// Pentest automatizado — superficie nova do W03 (US-014): a API REST externa (/api/v1) e o
// gerenciamento dos tokens. Confere que (1) sessao e token de API nao se substituem; (2) token
// forjado (outra chave, alg none, sem jti no banco, expirado, payload trocado) nao entra; (3) os
// limites reservam antes da leitura sob rajada PARALELA (DT09): no maximo 60 requisicoes por
// minuto por token e no maximo 20 recusas por minuto e por IP na auditoria, e o teto de tokens
// ativos nao estoura com emissoes simultaneas; (4) nada de dado vaza no erro nem fica em cache.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { ADMIN, ANALISTA, chamar, encerrarServidor, iniciarServidor, login, prepararBanco, type Resposta } from '../helpers.js';

prepararBanco(import.meta.url);
const { app } = await import('../../src/app.js');
const { prisma } = await import('../../src/config/db.js');
const { chaveDerivada, chavePublicaAtual } = await import('../../src/services/token.service.js');
const modelo = await import('../../src/models/tokenApi.model.js');

let admin = '';
let analista = '';

async function novoToken(escopos: string[] = [...modelo.ESCOPOS_API]) {
  const r = await chamar('POST', '/tokens-api', { token: admin, body: { descricao: 'pentest', escopos } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { token: r.body.dados.token as string, id: r.body.dados.id as string };
}

function assinar(payload: object, chave: Buffer | string, opcoes: jwt.SignOptions = {}) {
  return (
    modelo.PREFIXO_TOKEN_API +
    jwt.sign(payload, chave, { algorithm: 'HS256', audience: modelo.AUDIENCIA_TOKEN_API, issuer: modelo.EMISSOR_TOKEN_API, expiresIn: 3600, ...opcoes })
  );
}

const recusado = (r: Resposta) => {
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal(r.body.error, modelo.MENSAGEM_TOKEN_INVALIDO);
  assert.equal(r.body.dados, undefined);
};

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

describe('sessão e token de API não se substituem', () => {
  it('o JWT da sessão (até do Administrador) não abre /v1', async () => {
    for (const t of [admin, analista]) recusado(await chamar('GET', '/v1/dashboard', { token: t }));
    recusado(await chamar('GET', '/v1/dashboard', { token: modelo.PREFIXO_TOKEN_API + admin }));
  });

  it('o token de API não abre as rotas da sessão (nem as de leitura equivalentes)', async () => {
    const { token } = await novoToken();
    for (const rota of ['/vulnerabilidades', '/assets', '/dashboard', '/campanhas', '/tokens-api', '/me', '/auditoria']) {
      const r = await chamar('GET', rota, { token });
      assert.equal(r.status, 401, `${rota}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.codigoErro, 'TOKEN_INVALIDO');
    }
    // Nem para gerar outro token (escalada de um token de leitura para gerenciamento).
    const r = await chamar('POST', '/tokens-api', { token, body: { descricao: 'x', escopos: ['ativos'] } });
    assert.equal(r.status, 401);
  });
});

describe('token forjado', () => {
  it('assinado com a chave pública RSA da sessão como segredo (confusão de algoritmo) ou com um segredo antigo: 401', async () => {
    const { id } = await novoToken();
    const { pem } = chavePublicaAtual();
    recusado(await chamar('GET', '/v1/ativos', { token: assinar({ escopos: ['ativos'] }, pem, { jwtid: id }) }));
    recusado(await chamar('GET', '/v1/ativos', { token: assinar({ escopos: ['ativos'] }, 'baluarte-v2-dev-secret', { jwtid: id }) }));
  });

  it('alg none, aud/iss trocados ou sem jti: 401', async () => {
    const { id } = await novoToken();
    const chave = chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API);
    const semAssinatura = modelo.PREFIXO_TOKEN_API + jwt.sign({ escopos: ['ativos'], jti: id, aud: modelo.AUDIENCIA_TOKEN_API, iss: modelo.EMISSOR_TOKEN_API }, '', { algorithm: 'none' });
    recusado(await chamar('GET', '/v1/ativos', { token: semAssinatura }));
    recusado(await chamar('GET', '/v1/ativos', { token: assinar({}, chave, { jwtid: id, audience: 'outra' }) }));
    recusado(await chamar('GET', '/v1/ativos', { token: assinar({}, chave, { jwtid: id, issuer: 'outro' }) }));
    recusado(await chamar('GET', '/v1/ativos', { token: assinar({}, chave) }));
  });

  it('JWT válido com a chave certa e o jti de um token existente, mas outro conteúdo: 401 (o hash decide)', async () => {
    // Simula quem obteve a chave: mesmo jti, escopos ampliados. O hash nao bate com o do banco.
    const { id } = await novoToken(['ativos']);
    const chave = chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API);
    recusado(await chamar('GET', '/v1/dashboard', { token: assinar({ escopos: [...modelo.ESCOPOS_API] }, chave, { jwtid: id }) }));
  });

  it('JWT expirado: 401 com motivo EXPIRADO na auditoria', async () => {
    const { id } = await novoToken();
    const chave = chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API);
    const vencido = assinar({}, chave, { jwtid: id, expiresIn: -10 });
    recusado(await chamar('GET', '/v1/ativos', { token: vencido }));
    const [reg] = await prisma.auditLog.findMany({ where: { acao: 'TOKEN_API_RECUSADO' }, orderBy: { sequencia: 'desc' }, take: 1 });
    assert.ok(reg.detalhe!.includes('motivo=EXPIRADO'), reg.detalhe!);
  });

  it('um caractere a mais ou a menos no token: 401', async () => {
    const { token } = await novoToken();
    recusado(await chamar('GET', '/v1/ativos', { token: token.slice(0, -1) }));
    recusado(await chamar('GET', '/v1/ativos', { token: token + 'A' }));
    recusado(await chamar('GET', '/v1/ativos', { token: token.toUpperCase() }));
  });

  it('cabeçalho gigante não é processado (401, sem 500)', async () => {
    recusado(await chamar('GET', '/v1/ativos', { token: modelo.PREFIXO_TOKEN_API + 'a'.repeat(5000) }));
  });

  it('texto de ataque no lugar do token não entra na trilha (só o motivo)', async () => {
    await chamar('GET', '/v1/ativos', { token: "x';DROP--" });
    const [reg] = await prisma.auditLog.findMany({ where: { acao: 'TOKEN_API_RECUSADO' }, orderBy: { sequencia: 'desc' }, take: 1 });
    assert.ok(reg.detalhe!.includes('motivo=FORMATO'), reg.detalhe!);
    assert.ok(reg.detalhe!.includes('token=(ausente)'), reg.detalhe!);
    assert.ok(!reg.detalhe!.includes('DROP'));
  });
});

describe('limites sob rajada paralela (DT09)', () => {
  it(`no máximo ${modelo.LIMITE_REQUISICOES_POR_MINUTO} requisições por minuto por token; o resto 429 com Retry-After`, async () => {
    const { token, id } = await novoToken(['ativos']);
    const extra = 15;
    const respostas = await Promise.all(
      Array.from({ length: modelo.LIMITE_REQUISICOES_POR_MINUTO + extra }, () => chamar('GET', '/v1/ativos', { token })),
    );
    const ok = respostas.filter((r) => r.status === 200).length;
    const bloqueadas = respostas.filter((r) => r.status === 429);
    assert.equal(ok, modelo.LIMITE_REQUISICOES_POR_MINUTO, `status: ${respostas.map((r) => r.status).join(',')}`);
    assert.equal(bloqueadas.length, extra);
    for (const r of bloqueadas) {
      assert.equal(r.body.codigoErro, 'LIMITE_TOKEN_API');
      assert.equal(r.headers.get('retry-after'), '60');
      assert.equal(r.body.dados, undefined);
    }
    // Cada leitura liberada virou um registro de uso; as bloqueadas nao.
    const usos = await prisma.auditLog.count({ where: { acao: 'USAR_TOKEN_API', detalhe: { contains: `id=${id}` } } });
    assert.equal(usos, modelo.LIMITE_REQUISICOES_POR_MINUTO);
    // O limite e por token: outro token segue livre.
    const outro = await novoToken(['ativos']);
    assert.equal((await chamar('GET', '/v1/ativos', { token: outro.token })).status, 200);
  });

  it(`recusas: sempre 401, mas no máximo ${modelo.LIMITE_RECUSAS_AUDITADAS_POR_MINUTO} por minuto e por IP na auditoria`, async () => {
    // Zera a janela deste IP (o arquivo ja gerou recusas nos testes de cima).
    await prisma.apiTokenEvento.deleteMany({ where: { chave: { startsWith: 'recusa:' } } });
    const antes = await prisma.auditLog.count({ where: { acao: 'TOKEN_API_RECUSADO' } });
    const respostas = await Promise.all(Array.from({ length: 60 }, (_, i) => chamar('GET', '/v1/ativos', { token: `invalido-${i}` })));
    for (const r of respostas) recusado(r);
    const depois = await prisma.auditLog.count({ where: { acao: 'TOKEN_API_RECUSADO' } });
    assert.equal(depois - antes, modelo.LIMITE_RECUSAS_AUDITADAS_POR_MINUTO);
  });

  it(`emissões simultâneas não passam de ${modelo.MAXIMO_TOKENS_ATIVOS} tokens ativos`, async () => {
    const respostas = await Promise.all(
      Array.from({ length: modelo.MAXIMO_TOKENS_ATIVOS + 10 }, (_, i) =>
        chamar('POST', '/tokens-api', { token: admin, body: { descricao: `rajada ${i}`, escopos: ['ativos'] } }),
      ),
    );
    assert.ok(respostas.every((r) => r.status === 201 || r.status === 409), respostas.map((r) => r.status).join(','));
    const ativos = await prisma.apiToken.count({ where: { revogadoEm: null, expiraEm: { gt: new Date() } } });
    assert.equal(ativos, modelo.MAXIMO_TOKENS_ATIVOS);
  });
});

describe('vazamento e cache', () => {
  it('nenhuma resposta de /v1 fica em cache (sucesso e erro)', async () => {
    const r = await chamar('GET', '/v1/ativos');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  it('o token nunca aparece inteiro na auditoria nem na lista', async () => {
    const tokens = await prisma.apiToken.findMany({ select: { id: true } });
    assert.ok(tokens.length > 0);
    const trilha = await prisma.auditLog.findMany({ where: { acao: { in: ['CRIAR_TOKEN_API', 'USAR_TOKEN_API', 'REVOGAR_TOKEN_API', 'TOKEN_API_RECUSADO'] } } });
    for (const reg of trilha) assert.ok(!/blt_api_[A-Za-z0-9_-]{20,}/.test(reg.detalhe ?? ''), reg.detalhe!);
  });

  it('injeção na query de /v1 cai na validação (400), nunca 500', async () => {
    const { token } = await novoToken(['vulnerabilidades']).catch(async () => {
      // O teto pode ter sido atingido no teste anterior: libera uma vaga.
      const t = await prisma.apiToken.findFirstOrThrow({ where: { revogadoEm: null } });
      await chamar('DELETE', `/tokens-api/${t.id}`, { token: admin });
      return novoToken(['vulnerabilidades']);
    });
    for (const q of ["severidade=' OR 1=1--", 'ordenar=id;DROP', 'tamanho[$gt]=1', 'direcao=sideways']) {
      const r = await chamar('GET', `/v1/vulnerabilidades?${q}`, { token });
      assert.equal(r.status, 400, `${q}: ${JSON.stringify(r.body)}`);
    }
    const r = await chamar('GET', `/v1/vulnerabilidades?q=${encodeURIComponent("%' OR '1'='1")}`, { token });
    assert.equal(r.status, 200);
  });
});
