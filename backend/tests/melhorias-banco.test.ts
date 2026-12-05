// Migrations das Melhorias de 14/10/2026, conferidas no banco: #5 (User.termosAceitosEm, removida no B40) e
// #6 (CampaignLinkHit: CHECK de tamanho, cascata, RLS, fechamento DT13 e o expurgo LGPD que
// anula ip/userAgent sem apagar a abertura). Banco isolado — ver helpers.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepararBanco } from './helpers.js';

prepararBanco(import.meta.url);

const { prisma } = await import('../src/config/db.js');

after(() => prisma.$disconnect());

const MIGRATION_ABERTURAS = readFileSync(
  new URL('../prisma/migrations/20261014120100_aberturas_link_campanha/migration.sql', import.meta.url),
  'utf8',
);
const ROLLBACK = new Error('rollback proposital');

/** Espera que a escrita seja recusada por uma restricao CHECK (23514). */
async function recusadaPorCheck(escrita: Promise<unknown>, motivo: string) {
  await assert.rejects(escrita, (e: { message?: string }) => {
    assert.match(e.message ?? '', /23514|check constraint/i, motivo);
    return true;
  }, motivo);
}

describe('#5 aposentado: coluna User.termosAceitosEm removida (B40)', () => {
  // O #5 (termos de uso) foi aposentado em 19/10/2026: o gate passou a ser a ciência do aviso de
  // monitoramento (MonitoringAcknowledgement, por versão). A coluna da migration de 14/10 ficou
  // parada até a migration 20261205160000_remover_termos_aceitos_em (B40) a remover.
  it('não existe mais na tabela User, e a migration que a cria continua no histórico', async () => {
    // Catalogo e _prisma_migrations com a credencial do dono (B38): a conferencia e sobre o
    // esquema, nao sobre o que o papel de aplicacao enxerga.
    const { prismaDono } = await import('./helpers.js');
    const dono = await prismaDono();
    const colunas = await dono.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'User'`;
    const nomes = colunas.map((c) => c.column_name);
    assert.ok(nomes.includes('sessaoEncerradaEm'), 'controle: a consulta enxerga as colunas da User');
    assert.ok(!nomes.includes('termosAceitosEm'), 'a coluna termosAceitosEm deveria ter sido removida');
    const aplicadas = await dono.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    await dono.$disconnect();
    const nomesMig = aplicadas.map((m) => m.migration_name);
    assert.ok(nomesMig.includes('20261014120000_termos_aceite'));
    assert.ok(nomesMig.includes('20261205160000_remover_termos_aceitos_em'));
  });
});

describe('#6 aberturas do link (CampaignLinkHit)', () => {
  let eventoId: string;

  before(async () => {
    const campanha = await prisma.campaign.create({
      data: { nome: 'Aberturas', template: 'urgencia', eventos: { create: [{ userId: 'u-002', destinatario: 'colaborador@empresa.com' }] } },
      include: { eventos: true },
    });
    eventoId = campanha.eventos[0].id;
  });

  it('grava aberturas com e sem ip/userAgent, várias por evento', async () => {
    await prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, ip: '2001:0db8:85a3:0000:0000:8a2e:0370:7334', userAgent: 'Mozilla/5.0' } });
    await prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, ip: '203.0.113.7' } });
    await prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId } });
    assert.equal(await prisma.campaignLinkHit.count({ where: { campaignEventId: eventoId } }), 3);
  });

  it('CHECK: ip até 45 caracteres e userAgent até 512, sem texto vazio', async () => {
    await prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, ip: 'a'.repeat(45), userAgent: 'u'.repeat(512) } });
    await recusadaPorCheck(prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, ip: 'a'.repeat(46) } }), 'ip com 46');
    await recusadaPorCheck(prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, userAgent: 'u'.repeat(513) } }), 'userAgent com 513');
    await recusadaPorCheck(prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, ip: '' } }), 'ip vazio');
    await recusadaPorCheck(prisma.campaignLinkHit.create({ data: { campaignEventId: eventoId, userAgent: '' } }), 'userAgent vazio');
  });

  it('expurgo LGPD: anular ip/userAgent de aberturas com mais de 90 dias mantém a contagem', async () => {
    const velha = await prisma.campaignLinkHit.create({
      data: { campaignEventId: eventoId, ip: '198.51.100.9', userAgent: 'antigo', registradoEm: new Date(Date.now() - 91 * 86_400_000) },
    });
    const antes = await prisma.campaignLinkHit.count({ where: { campaignEventId: eventoId } });

    const anuladas = await prisma.$executeRaw`
      UPDATE "CampaignLinkHit" SET "ip" = NULL, "userAgent" = NULL
      WHERE "registradoEm" < now() - interval '90 days' AND ("ip" IS NOT NULL OR "userAgent" IS NOT NULL)`;
    assert.equal(anuladas, 1, 'só a abertura velha perde ip/userAgent');

    const depois = await prisma.campaignLinkHit.findUniqueOrThrow({ where: { id: velha.id } });
    assert.equal(depois.ip, null);
    assert.equal(depois.userAgent, null);
    assert.equal(await prisma.campaignLinkHit.count({ where: { campaignEventId: eventoId } }), antes, 'a contagem não diminui');
    assert.ok(await prisma.campaignLinkHit.count({ where: { campaignEventId: eventoId, ip: { not: null } } }) > 0, 'as recentes mantêm o ip');
  });

  it('excluir a campanha leva o evento e as aberturas (cascata)', async () => {
    const c = await prisma.campaign.create({
      data: { nome: 'Cascata', template: 'curiosidade', eventos: { create: [{ userId: 'u-001', destinatario: 'analista@empresa.com' }] } },
      include: { eventos: true },
    });
    const ev = c.eventos[0].id;
    await prisma.campaignLinkHit.create({ data: { campaignEventId: ev, ip: '192.0.2.1' } });
    await prisma.campaign.delete({ where: { id: c.id } });
    assert.equal(await prisma.campaignLinkHit.count({ where: { campaignEventId: ev } }), 0);
  });

  it('RLS ligado e, com os papéis do Supabase, o bloco DT13 da migration fecha a tabela', async () => {
    const [rls] = await prisma.$queryRaw<Array<{ ligado: boolean }>>`
      SELECT relrowsecurity AS ligado FROM pg_class WHERE oid = '"CampaignLinkHit"'::regclass`;
    assert.equal(rls.ligado, true);

    const bloco = MIGRATION_ABERTURAS.match(/DO \$\$[\s\S]*?END \$\$;/);
    assert.ok(bloco, 'a migration precisa do bloco DO de fechamento');

    // Criar papel e conceder e coisa de migration: com a credencial do dono (B38).
    const { prismaDono } = await import('./helpers.js');
    const dono = await prismaDono();
    let resultado: Array<{ papel: string; tem: boolean }> = [];
    await assert.rejects(dono.$transaction(async (tx) => {
      for (const papel of ['anon', 'authenticated']) {
        await tx.$executeRawUnsafe(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${papel}') THEN CREATE ROLE ${papel} NOLOGIN; END IF;
        END $$`);
        // O que o Supabase concede por padrao a tabela nova (ALTER DEFAULT PRIVILEGES).
        await tx.$executeRawUnsafe(`GRANT ALL ON "CampaignLinkHit" TO ${papel}`);
      }
      const [antes] = await tx.$queryRaw<Array<{ ok: boolean }>>`
        SELECT has_table_privilege('anon', '"CampaignLinkHit"', 'TRUNCATE') AS ok`;
      assert.equal(antes.ok, true, 'pré-condição: o cenário do Supabase antes do bloco');

      await tx.$executeRawUnsafe(bloco[0]);

      resultado = await tx.$queryRaw`
        SELECT r.rolname AS papel,
               has_table_privilege(r.oid, '"CampaignLinkHit"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS tem
        FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')`;
      throw ROLLBACK;
    }), (e) => e === ROLLBACK);
    await dono.$disconnect();

    assert.equal(resultado.length, 2);
    assert.deepEqual(resultado.filter((l) => l.tem), []);
  });
});
