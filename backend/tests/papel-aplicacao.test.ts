// B38: a API conecta com um papel de aplicacao, distinto do dono das tabelas, e esse papel
// NAO consegue desligar a trava do AuditLog (B29) nem alterar a trilha por outro caminho.
// Prova pedida no cartao: com o papel de aplicacao, ALTER TABLE ... DISABLE TRIGGER falha,
// UPDATE e DELETE no AuditLog falham. O resto da suite (todas as rotas) roda com o mesmo papel.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PAPEL_APLICACAO_TESTE, prepararBanco, prismaDono } from './helpers.js';

prepararBanco(import.meta.url);
const { prisma } = await import('../src/config/db.js');
const { garantirPapelAplicacao } = await import('../scripts/papel-aplicacao.js');

/** Codigo SQLSTATE do erro do Postgres que o Prisma embrulhou (P2010 / raw query failed). */
async function erroDoBanco(promessa: Promise<unknown>): Promise<string> {
  try {
    await promessa;
  } catch (e) {
    const texto = String((e as Error).message ?? e) + JSON.stringify((e as { meta?: unknown }).meta ?? {});
    const codigo = texto.match(/\b(42501|42P01|0A000|P0001)\b/)?.[1];
    return codigo ?? texto;
  }
  return 'NAO FALHOU';
}

describe('papel de aplicacao (B38)', () => {
  before(async () => {
    await prisma.auditLog.create({ data: { usuarioId: null, acao: 'TESTE_B38', detalhe: 'registro recente' } });
  });
  after(() => prisma.$disconnect());

  test('a API conecta com o papel de aplicacao, que nao e dono, superusuario nem membro do dono', async () => {
    const [r] = await prisma.$queryRaw<{ usuario: string; dono: string; superusuario: boolean; membro: boolean }[]>`
      SELECT current_user AS "usuario",
             (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = '"AuditLog"'::regclass) AS "dono",
             (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS "superusuario",
             pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = '"AuditLog"'::regclass), 'MEMBER') AS "membro"`;
    assert.equal(r.usuario, PAPEL_APLICACAO_TESTE.usuario);
    assert.notEqual(r.dono, r.usuario);
    assert.equal(r.superusuario, false);
    assert.equal(r.membro, false);
  });

  test('ALTER TABLE "AuditLog" DISABLE TRIGGER falha (so o dono altera a tabela)', async () => {
    for (const sql of [
      'ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_somente_insercao"',
      'ALTER TABLE "AuditLog" DISABLE TRIGGER ALL',
      'ALTER TABLE "AuditLog" DISABLE TRIGGER USER',
      'DROP TRIGGER "AuditLog_somente_insercao" ON "AuditLog"',
      'ALTER FUNCTION auditoria_bloquear_alteracao() RENAME TO outra',
    ]) {
      assert.equal(await erroDoBanco(prisma.$executeRawUnsafe(sql)), '42501', sql);
    }
    const [{ ativos }] = await prisma.$queryRaw<{ ativos: bigint }[]>`
      SELECT count(*) AS "ativos" FROM pg_trigger WHERE tgrelid = '"AuditLog"'::regclass AND tgenabled <> 'D' AND NOT tgisinternal`;
    assert.equal(Number(ativos), 3, 'os tres triggers do AuditLog continuam ligados');
  });

  test('UPDATE, DELETE e TRUNCATE no AuditLog falham por permissao, antes mesmo do trigger', async () => {
    assert.equal(await erroDoBanco(prisma.$executeRaw`UPDATE "AuditLog" SET "detalhe" = 'alterado'`), '42501');
    assert.equal(await erroDoBanco(prisma.$executeRaw`DELETE FROM "AuditLog"`), '42501');
    assert.equal(await erroDoBanco(prisma.$executeRawUnsafe('TRUNCATE "AuditLog"')), '42501');
    // Ligar a variavel da retencao na mao nao abre o DELETE: falta a permissao, nao so o trigger.
    const ligada = await erroDoBanco(
      prisma.$transaction([
        prisma.$executeRaw`SELECT set_config('baluarte.retencao', 'on', true)`,
        prisma.$executeRaw`DELETE FROM "AuditLog"`,
      ]),
    );
    assert.equal(ligada, '42501');
    const [{ total }] = await prisma.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS "total" FROM "AuditLog" WHERE "acao" = 'TESTE_B38'`;
    assert.equal(Number(total), 1);
  });

  test('a sequence da trilha, o historico de migrations e o schema ficam fora do alcance', async () => {
    assert.equal(await erroDoBanco(prisma.$queryRaw`SELECT nextval('"AuditLog_sequencia_seq"')`), '42501');
    assert.equal(await erroDoBanco(prisma.$queryRaw`SELECT setval('"AuditLog_sequencia_seq"', 1)`), '42501');
    // Sequence de chave (SERIAL do historico de status): o INSERT pede nextval, mas nao setval.
    const [chave] = await prisma.$queryRaw<{ usage: boolean; update: boolean }[]>`
      SELECT has_sequence_privilege('"FindingStatusChange_id_seq"', 'USAGE') AS "usage",
             has_sequence_privilege('"FindingStatusChange_id_seq"', 'UPDATE') AS "update"`;
    assert.deepEqual(chave, { usage: true, update: false });
    assert.equal(await erroDoBanco(prisma.$queryRaw`SELECT setval('"FindingStatusChange_id_seq"', 1)`), '42501');
    assert.equal(await erroDoBanco(prisma.$queryRaw`SELECT count(*) FROM "_prisma_migrations"`), '42501');
    assert.equal(await erroDoBanco(prisma.$executeRawUnsafe('CREATE TABLE "Intrusa" (id int)')), '42501');
    // GRANT sem ser dono nem ter GRANT OPTION nao falha: o Postgres so avisa "no privileges were
    // granted". O has_table_privilege abaixo confere que o DELETE continuou negado.
    await prisma.$executeRawUnsafe(`GRANT DELETE ON "AuditLog" TO ${PAPEL_APLICACAO_TESTE.usuario}`);
    const [p] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege('"AuditLog"', 'SELECT') AS "select",
             has_table_privilege('"AuditLog"', 'INSERT') AS "insert",
             has_table_privilege('"AuditLog"', 'UPDATE') AS "update",
             has_table_privilege('"AuditLog"', 'DELETE') AS "delete",
             has_table_privilege('"AuditLog"', 'TRUNCATE') AS "truncate",
             has_table_privilege('"AuditLog"', 'TRIGGER') AS "trigger",
             has_table_privilege('"AuditLog"', 'REFERENCES') AS "references",
             has_schema_privilege('public', 'CREATE') AS "criarNoSchema"`;
    assert.deepEqual(p, {
      select: true,
      insert: true,
      update: false,
      delete: false,
      truncate: false,
      trigger: false,
      references: false,
      criarNoSchema: false,
    });
  });

  test('nas tabelas de negocio: SELECT, INSERT, UPDATE e DELETE, e nada de TRUNCATE', async () => {
    const linhas = await prisma.$queryRaw<{ tabela: string; ok: boolean; truncate: boolean }[]>`
      SELECT c.relname AS "tabela",
             has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE') AND
               has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT') AND
               has_table_privilege(c.oid, 'UPDATE') AND has_table_privilege(c.oid, 'DELETE') AS "ok",
             has_table_privilege(c.oid, 'TRUNCATE') AS "truncate"
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND c.relname NOT IN ('AuditLog', '_prisma_migrations')`;
    assert.ok(linhas.length >= 20, `esperava as tabelas de negocio, vieram ${linhas.length}`);
    for (const l of linhas) {
      assert.equal(l.ok, true, `${l.tabela} sem CRUD`);
      assert.equal(l.truncate, false, `${l.tabela} com TRUNCATE`);
    }
  });

  test('o INSERT encadeia (trigger SECURITY DEFINER) e a retencao continua apagando o que tem mais de 12 meses', async () => {
    const antigo = new Date(Date.now() - 400 * 24 * 3600 * 1000);
    const criado = await prisma.auditLog.create({ data: { usuarioId: null, acao: 'TESTE_B38_ANTIGO', detalhe: null, timestamp: antigo } });
    const [elo] = await prisma.$queryRaw<{ sequencia: bigint; hash: string | null }[]>`
      SELECT "sequencia", "hash" FROM "AuditLog" WHERE "id" = ${criado.id}`;
    assert.ok(elo.sequencia > 0n, 'a sequencia veio do trigger');
    assert.match(elo.hash ?? '', /^[0-9a-f]{64}$/);

    // O registro antigo entrou DEPOIS dos recentes do seed, e a retencao so apaga o prefixo da
    // cadeia: aqui confere-se que a funcao roda com o papel. Que ela apaga o prefixo antigo, com
    // o mesmo papel, e o tests/auditoria-trava.test.ts (a suite inteira roda com ele).
    const { aplicarRetencao } = await import('../src/repositories/auditoria.repository.js');
    const r = await aplicarRetencao(12);
    assert.equal(typeof r.apagados, 'number');
    assert.equal(await erroDoBanco(aplicarRetencao(6)), 'P0001', 'menos de 12 meses continua recusado');
  });

  test('a verificacao de integridade le a cadeia com o papel (EXECUTE em auditoria_calcular_hash)', async () => {
    const { lotesDaCadeia } = await import('../src/repositories/auditoria.repository.js');
    let n = 0;
    for await (const lote of lotesDaCadeia(50)) for (const elo of lote) {
      n++;
      assert.equal(elo.calculado, elo.hash);
    }
    assert.ok(n > 0);
  });

  test('o script recusa papel com atributo de administrador e nao mexe em credencial unica', async () => {
    const dono = await prismaDono();
    const intruso = 'baluarte_b38_admin_teste';
    try {
      await dono.$executeRawUnsafe(`DROP ROLE IF EXISTS ${intruso}`);
      await dono.$executeRawUnsafe(`CREATE ROLE ${intruso} LOGIN CREATEDB PASSWORD 'qualquer-senha-longa-123'`);
      const urlIntruso = new URL(process.env.DIRECT_URL!);
      urlIntruso.username = intruso;
      urlIntruso.password = 'qualquer-senha-longa-123';
      await assert.rejects(garantirPapelAplicacao(process.env.DIRECT_URL!, urlIntruso.toString()), /administrador/);

      const unica = await garantirPapelAplicacao(process.env.DIRECT_URL!, process.env.DIRECT_URL!);
      assert.equal(unica.modo, 'credencial-unica');

      // Idempotente: rodar de novo nao cria policy repetida nem muda o resultado.
      const denovo = await garantirPapelAplicacao(process.env.DIRECT_URL!, process.env.DATABASE_URL!);
      assert.equal(denovo.modo, 'papel-separado');
      assert.equal(denovo.policies, 0);
    } finally {
      await dono.$executeRawUnsafe(`DROP ROLE IF EXISTS ${intruso}`);
      await dono.$disconnect();
    }
  });

  test('o dono continua podendo desligar a trava: o limite que sobra e o da credencial do dono', async () => {
    const dono = await prismaDono();
    try {
      // Dentro de uma transacao desfeita: prova o limite sem deixar a trava desligada.
      await assert.rejects(
        dono.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_somente_insercao"');
          throw new Error('desfazer');
        }),
        /desfazer/,
      );
    } finally {
      await dono.$disconnect();
    }
  });
});
