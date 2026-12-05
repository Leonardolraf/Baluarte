// EXIGIR_FUNNEL=1 (B39, config/exigirFunnel.ts): so passa a requisicao com
// `Tailscale-Funnel-Request: ?1`, o cabecalho que o tailscaled escreve; excecao unica: /health.
// O caso desligado (sem a variavel, nada muda) esta em exigir-funnel-desligado.test.ts. Banco
// isolado (helpers.ts).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, chamar, encerrarServidor, esperaErro, iniciarServidor, prepararBanco, urlBase } from './helpers.js';

prepararBanco(import.meta.url);
// Depois do prepararBanco (que apaga a variavel) e antes de importar a app, que le na carga.
process.env.EXIGIR_FUNNEL = '1';

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');

const FUNNEL = { 'Tailscale-Funnel-Request': '?1' };
let raiz: string;

before(async () => {
  await iniciarServidor(app);
  raiz = urlBase().replace(/\/api$/, '');
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

describe('EXIGIR_FUNNEL=1', () => {
  it('sem o cabeçalho: 403 ORIGEM_NAO_PERMITIDA, inclusive no login do contrato', async () => {
    const r = await chamar('POST', '/login', { body: { email: ADMIN.email, senha: ADMIN.senha } });
    esperaErro(r, 403, 'ORIGEM_NAO_PERMITIDA');
    // O 403 sai depois do helmet: com os cabecalhos de seguranca.
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });

  it('com o cabeçalho do Funnel: a requisição segue (login 200)', async () => {
    const r = await chamar('POST', '/login', { body: { email: ADMIN.email, senha: ADMIN.senha }, headers: FUNNEL });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.dados.token);
  });

  for (const valor of ['?0', '1', 'true', '']) {
    it(`cabeçalho com valor ${JSON.stringify(valor)} não vale`, async () => {
      const r = await chamar('GET', '/dashboard', { headers: { 'Tailscale-Funnel-Request': valor } });
      esperaErro(r, 403, 'ORIGEM_NAO_PERMITIDA');
    });
  }

  it('o nome do cabeçalho não diferencia caixa (HTTP), o valor sim', async () => {
    const r = await chamar('GET', '/dashboard', { headers: { 'tailscale-funnel-request': '?1' } });
    // Passou do middleware: a proxima barreira e o login.
    assert.equal(r.status, 401, JSON.stringify(r.body));
  });

  it('rota inexistente sem o cabeçalho: 403, não 404 (quem não veio pelo Funnel não mapeia rotas)', async () => {
    const r = await chamar('GET', '/nao-existe');
    esperaErro(r, 403, 'ORIGEM_NAO_PERMITIDA');
  });

  it('o corpo de quem é recusado nem é lido: JSON malformado dá 403, não 400', async () => {
    const r = await chamar('POST', '/login', { raw: '{malformado' });
    esperaErro(r, 403, 'ORIGEM_NAO_PERMITIDA');
  });

  describe('exceção: /health (healthcheck do Docker, por dentro do contêiner)', () => {
    for (const caminho of ['/health', '/health/', '/HEALTH', '/health?origem=docker']) {
      it(`GET ${caminho} sem o cabeçalho: 200`, async () => {
        const r = await fetch(raiz + caminho);
        assert.equal(r.status, 200);
        assert.deepEqual(await r.json(), { status: 'ok' });
      });
    }

    for (const caminho of ['/healthz', '/health/x', '/api/health', '/x/health']) {
      it(`GET ${caminho} sem o cabeçalho não é exceção: 403`, async () => {
        const r = await fetch(raiz + caminho);
        assert.equal(r.status, 403);
        assert.equal((await r.json()).codigoErro, 'ORIGEM_NAO_PERMITIDA');
      });
    }
  });

  describe('agente osquery NÃO é exceção (em produção ele chega pelo Funnel)', () => {
    it('inscrição sem o cabeçalho: 403', async () => {
      const r = await chamar('POST', '/agentes/osquery/enroll', { body: { enroll_secret: 'x', host_identifier: 'h' } });
      esperaErro(r, 403, 'ORIGEM_NAO_PERMITIDA');
    });

    it('inscrição com o cabeçalho: chega à regra do agente (sem segredo configurado, 503)', async () => {
      const r = await chamar('POST', '/agentes/osquery/enroll', { body: { enroll_secret: 'x', host_identifier: 'h' }, headers: FUNNEL });
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body.codigoErro, 'INSCRICAO_DESLIGADA');
    });

    it('config com chave inválida e o cabeçalho: resposta do agente (node_invalid), não o 403', async () => {
      const r = await chamar('POST', '/agentes/osquery/config', { body: { node_key: 'desconhecida' }, headers: FUNNEL });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.node_invalid, true);
      assert.equal(r.body.codigoErro, 'NODE_KEY_INVALIDA');
    });
  });
});
