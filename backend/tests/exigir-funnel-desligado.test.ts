// Sem EXIGIR_FUNNEL (o padrao: desenvolvimento, suites, compose local e plano B na Vercel), o
// cabecalho do Tailscale Funnel nao e exigido: nada muda (B39). O caso ligado esta em
// exigir-funnel.test.ts. Banco isolado (helpers.ts).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, chamar, encerrarServidor, iniciarServidor, prepararBanco } from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');

before(async () => {
  await iniciarServidor(app);
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

describe('EXIGIR_FUNNEL ausente', () => {
  it('a variável está mesmo ausente (helpers.ts a apaga)', () => {
    assert.equal(process.env.EXIGIR_FUNNEL, undefined);
  });

  it('login sem o cabeçalho do Funnel: 200', async () => {
    const r = await chamar('POST', '/login', { body: { email: ADMIN.email, senha: ADMIN.senha } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  it('rota inexistente sem o cabeçalho: 404 de sempre', async () => {
    const r = await chamar('GET', '/nao-existe');
    assert.equal(r.status, 404);
    assert.equal(r.body.codigoErro, 'ROTA_NAO_ENCONTRADA');
  });

  it('agente sem o cabeçalho: chega à regra do agente (503 sem segredo)', async () => {
    const r = await chamar('POST', '/agentes/osquery/enroll', { body: { enroll_secret: 'x', host_identifier: 'h' } });
    assert.equal(r.status, 503, JSON.stringify(r.body));
  });
});
