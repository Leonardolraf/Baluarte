// B29 (RNF-002), trava no banco — migration 20261012120000_auditoria_imutavel. Com ela, o
// AuditLog e imutavel no banco: UPDATE, DELETE e TRUNCATE recusados pelos triggers, com
// excecao so para a retencao de 12 meses (auditoria_aplicar_retencao). A cadeia de hash e a
// verificacao estao em auditoria-integridade.test.ts. Banco isolado (ver helpers.ts).
// B38: a app conecta com o papel de aplicacao, que ja nem tem UPDATE/DELETE/TRUNCATE no AuditLog
// (tests/papel-aplicacao.test.ts). A trava continua valendo para o DONO, e e isso que estes
// testes provam: as tentativas abaixo vao com a credencial do dono e quem recusa e o trigger.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, chamar, encerrarServidor, iniciarServidor, login, prepararBanco, prismaDono } from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const dono = await prismaDono();

let admin: string;
let colaborador: string;

/** Instante de `meses` meses atras, em UTC. */
function atras(meses: number): Date {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - meses);
  return d;
}

const recusa = (e: { message?: string }) => /somente insercao/.test(e.message ?? '');

let antigos: string[] = [];
let recente: string;

before(async () => {
  assert.equal(await prisma.auditLog.count(), 0, 'esperava a trilha vazia depois do seed');
  for (const quando of [atras(14), atras(13)]) {
    antigos.push((await prisma.auditLog.create({ data: { acao: 'ANTIGO_TRAVA', timestamp: quando } })).id);
  }
  recente = (await prisma.auditLog.create({ data: { acao: 'RECENTE_TRAVA', timestamp: atras(11) } })).id;
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  colaborador = await login('colaborador@empresa.com', 'Colab@123');
});
after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
  await dono.$disconnect();
});

async function integridade() {
  const r = await chamar('GET', '/auditoria/integridade', { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.dados as { integra: boolean; registrosVerificados: number; travaNoBanco: boolean };
}

describe('B29 trava: só inserção no banco', () => {
  it('UPDATE falha, mesmo para o dono', async () => {
    await assert.rejects(dono.auditLog.update({ where: { id: recente }, data: { detalhe: 'x' } }), recusa);
    await assert.rejects(dono.auditLog.updateMany({ data: { acao: 'X' } }), recusa);
    assert.equal((await dono.auditLog.findUnique({ where: { id: recente } }))!.detalhe, null);
  });

  it('DELETE falha, mesmo para o dono, inclusive de registro com mais de 12 meses', async () => {
    await assert.rejects(dono.auditLog.delete({ where: { id: recente } }), recusa);
    await assert.rejects(dono.auditLog.delete({ where: { id: antigos[0] } }), recusa);
    await assert.rejects(dono.auditLog.deleteMany(), recusa);
    assert.equal(await dono.auditLog.count({ where: { id: { in: [...antigos, recente] } } }), 3);
  });

  it('TRUNCATE falha, mesmo para o dono', async () => {
    await assert.rejects(dono.$executeRawUnsafe('TRUNCATE "AuditLog"'), recusa);
  });

  it('a variável da retenção não libera registro com 12 meses ou menos', async () => {
    await assert.rejects(
      dono.$transaction([
        dono.$queryRaw`SELECT set_config('baluarte.retencao', 'on', true)`,
        dono.$executeRaw`DELETE FROM "AuditLog" WHERE "id" = ${recente}`,
      ]),
      recusa,
    );
    assert.ok(await dono.auditLog.findUnique({ where: { id: recente } }));
  });

  it('a política publica a trava só enquanto ela está ligada', async () => {
    const politica = async () => (await chamar('GET', '/configuracoes/seguranca', { token: colaborador })).body.dados.auditoria;
    assert.deepEqual(await politica(), { registraAcoes: true, logImutavel: true, retencaoMeses: 12 });
    assert.equal((await integridade()).travaNoBanco, true);
    // So o dono desliga a trava (B38): a app conecta com o papel de aplicacao, que nao pode.
    await dono.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_somente_insercao"');
    try {
      assert.equal((await politica()).logImutavel, false);
      assert.equal((await integridade()).travaNoBanco, false);
    } finally {
      await dono.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER "AuditLog_somente_insercao"');
    }
    assert.equal((await politica()).logImutavel, true);
  });
});

describe('B29 trava: a retenção continua funcionando com a trava ligada', () => {
  it('POST /auditoria/retencao apaga os registros com mais de 12 meses e a cadeia segue íntegra', async () => {
    const r = await chamar('POST', '/auditoria/retencao', { token: admin });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.apagados, 2);
    assert.equal(await prisma.auditLog.count({ where: { id: { in: antigos } } }), 0);
    assert.ok(await prisma.auditLog.findUnique({ where: { id: recente } }));
    const v = await integridade();
    assert.equal(v.integra, true);
    assert.equal(v.travaNoBanco, true);
  });

  it('fora da função de retenção a exclusão continua recusada', async () => {
    await assert.rejects(dono.auditLog.deleteMany({ where: { acao: 'APLICAR_RETENCAO_AUDITORIA' } }), recusa);
  });
});

describe('B29 trava: funções novas fechadas (DT13)', () => {
  it('as funções dos triggers da trava não ficam executáveis por PUBLIC', async () => {
    const linhas = await prisma.$queryRaw<Array<{ proname: string }>>`
      SELECT p.proname FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE n.nspname = 'public'
        AND p.proname IN ('auditoria_bloquear_alteracao', 'auditoria_bloquear_truncate')
        AND a.grantee = 0`;
    assert.deepEqual(linhas, []);
  });
});
