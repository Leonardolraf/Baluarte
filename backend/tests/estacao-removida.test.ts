// DT37 — achados de estacao removida. A estacao so sai do banco por SQL direto (a API nunca a
// apaga); o trigger estacao_antes_de_remover recusa a exclusao com achado em aberto e, sem ele,
// grava nome, host e instante nos achados antes de soltar o vinculo. Depois da exclusao os
// achados aparecem no filtro `origem=estacao-removida` e no resumo de GET /estacoes, e as contagens
// fecham: global = scanner + soma por estacao + estacoes removidas, na lista e no dashboard.
// Banco Postgres isolado (baluarte_test_estacao_removida) — ver helpers.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ADMIN, chamar, encerrarServidor, esperaErro, iniciarServidor, login, prepararBanco } from './helpers.js';

prepararBanco(import.meta.url);

const SEGREDO = randomBytes(24).toString('hex');
process.env.OSQUERY_ENROLL_SECRET = SEGREDO;

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');

let admin = '';
let colaborador = '';
let seq = 0;

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  colaborador = await login('colaborador@empresa.com', 'Colab@123');
});
after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

/** Inscreve uma estacao pelo fluxo do osquery e devolve o registro com o ativo. */
async function inscrever(hostname: string) {
  seq += 1;
  const hostIdentifier = `5e7a1c2e-${String(seq).padStart(4, '0')}-4a1b-9c3d-${randomBytes(6).toString('hex')}`;
  const r = await chamar('POST', '/agentes/osquery/enroll', {
    body: {
      enroll_secret: SEGREDO,
      host_identifier: hostIdentifier,
      host_details: {
        os_version: { name: 'Ubuntu', version: '22.04.4 LTS', platform: 'ubuntu', build: '' },
        system_info: { hostname, computer_name: hostname },
      },
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return prisma.workstation.findUniqueOrThrow({ where: { hostIdentifier }, include: { asset: true } });
}

/** Achados de estacao (como o cruzamento grava: varredura concluida no ativo, base OSV). */
async function achados(assetId: string, workstationId: string | null, status: string[]) {
  const scan = await prisma.scan.create({ data: { assetId, status: 'CONCLUIDA', concluidoEm: new Date() } });
  for (const [i, s] of status.entries()) {
    seq += 1;
    await prisma.finding.create({
      data: {
        scanId: scan.id,
        workstationId,
        categoriaOwasp: 'A06:2021 – Vulnerable and Outdated Components',
        cvss: 7.5,
        severidade: 'Alto',
        descricao: `CVE-2024-${String(1000 + seq)} em pacote${i}`,
        evidencia: 'Inventário do osquery (teste do DT37).',
        cve: `CVE-2024-${String(1000 + seq)}`,
        programa: `pacote${i}`,
        programaVersao: '1.0',
        baseVulnerabilidade: 'OSV',
        status: s,
      },
    });
  }
}

const removerPorSql = (id: string) => prisma.$executeRaw`DELETE FROM "Workstation" WHERE "id" = ${id}`;

const soma = (o: { scanner: number; estacao: number; estacaoRemovida: number }) => o.scanner + o.estacao + o.estacaoRemovida;

describe('exclusão da estação (trigger)', () => {
  it('recusa a exclusão com achado em aberto e não toca em nada', async () => {
    const e = await inscrever('ws-recusa');
    await achados(e.assetId, e.id, ['Aberta', 'Resolvida']);
    await assert.rejects(removerPorSql(e.id), /achado\(s\) em aberto: exclusao recusada/);
    const ainda = await prisma.finding.findMany({ where: { workstationId: e.id } });
    assert.equal(ainda.length, 2);
    assert.ok(ainda.every((f) => f.estacaoRemovidaNome === null));
    assert.ok(await prisma.workstation.findUnique({ where: { id: e.id } }));
  });

  it('"Risco aceito" e "Resolvida" não seguram a exclusão; os achados ganham nome, host e instante', async () => {
    const e = await inscrever('ws-removida');
    await achados(e.assetId, e.id, ['Resolvida', 'Risco aceito']);
    const antes = Date.now();
    assert.equal(await removerPorSql(e.id), 1);
    const orfaos = await prisma.finding.findMany({ where: { scan: { assetId: e.assetId } } });
    assert.equal(orfaos.length, 2, 'nenhum achado apagado');
    for (const f of orfaos) {
      assert.equal(f.workstationId, null);
      assert.equal(f.estacaoRemovidaNome, e.asset.nome);
      assert.equal(f.estacaoRemovidaHost, e.asset.host);
      assert.ok(f.estacaoRemovidaEm && f.estacaoRemovidaEm.getTime() >= antes - 1000);
    }
    // O inventario continua caindo em cascata, como antes.
    assert.equal(await prisma.workstationSoftware.count({ where: { workstationId: e.id } }), 0);
  });

  it('o banco recusa estação removida num achado ainda vinculado (CHECK)', async () => {
    const e = await inscrever('ws-check');
    await achados(e.assetId, e.id, ['Aberta']);
    await assert.rejects(
      prisma.$executeRaw`UPDATE "Finding" SET "estacaoRemovidaNome" = 'x' WHERE "workstationId" = ${e.id}`,
      /Finding_estacaoRemovida_check/,
    );
  });
});

describe('visão e contagens', () => {
  it('órfão antigo (sem nome gravado, em aberto) também aparece e entra na conta', async () => {
    // Antes do DT37 o SET NULL deixava o achado sem estacao e sem nada que a identificasse.
    const e = await inscrever('ws-legado');
    await achados(e.assetId, null, ['Aberta']);

    const r = await chamar('GET', '/vulnerabilidades?origem=estacao-removida&tamanho=100', { token: admin });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // ws-removida (2, com nome) + ws-legado (1, sem nome)
    assert.equal(r.body.resumo.total, 3);
    assert.equal(r.body.dados.filter((f: any) => f.estacaoRemovida?.nome === 'ws-removida').length, 2);
    assert.ok(r.body.dados.every((f: any) => f.programa !== null));

    const est = await chamar('GET', '/estacoes', { token: admin });
    assert.equal(est.status, 200);
    const grupos = est.body.resumo.estacoesRemovidas;
    const nomeado = grupos.find((g: any) => g.nome === 'ws-removida');
    assert.deepEqual({ total: nomeado.total, abertos: nomeado.abertos }, { total: 2, abertos: 0 });
    assert.ok(nomeado.removidaEm);
    const semNome = grupos.find((g: any) => g.nome === null);
    assert.deepEqual({ total: semNome.total, abertos: semNome.abertos, removidaEm: semNome.removidaEm }, { total: 1, abertos: 1, removidaEm: null });
    assert.deepEqual(est.body.resumo.achados.estacoesRemovidas, { total: 3, abertos: 1 });
  });

  it('global = varredura + soma por estação + estações removidas (lista e GET /estacoes)', async () => {
    // Um achado do scanner num ativo de rede, para as tres parcelas existirem.
    const ativo = await prisma.asset.create({ data: { nome: 'Portal DT37', host: 'portal-dt37.empresa.com', tipo: 'Servidor' } });
    const scan = await prisma.scan.create({ data: { assetId: ativo.id, status: 'CONCLUIDA', concluidoEm: new Date() } });
    await prisma.finding.create({
      data: { scanId: scan.id, categoriaOwasp: 'A03:2021 – Injection', cvss: 9.8, severidade: 'Crítico', descricao: 'SQLi', evidencia: 'teste' },
    });
    const lista = await chamar('GET', '/vulnerabilidades?tamanho=1', { token: admin });
    const est = await chamar('GET', '/estacoes', { token: admin });
    const porOrigem = lista.body.resumo.porOrigem;
    assert.equal(soma(porOrigem), lista.body.resumo.total);

    const somaEstacoes = est.body.dados.reduce((t: number, e: any) => t + e.totalAchados, 0);
    assert.equal(porOrigem.estacao, somaEstacoes);
    assert.equal(est.body.resumo.achados.estacoes.total, somaEstacoes);
    assert.equal(porOrigem.estacaoRemovida, est.body.resumo.achados.estacoesRemovidas.total);
    assert.ok(porOrigem.scanner > 0);

    // Cada origem filtrada devolve exatamente a sua parcela.
    for (const [origem, chave] of [['scanner', 'scanner'], ['estacao', 'estacao'], ['estacao-removida', 'estacaoRemovida']] as const) {
      const r = await chamar('GET', `/vulnerabilidades?origem=${origem}&tamanho=1`, { token: admin });
      assert.equal(r.body.resumo.total, porOrigem[chave], origem);
    }
  });

  it('dashboard: as abertas por origem somam o KPI e batem com a lista e com GET /estacoes', async () => {
    const d = await chamar('GET', '/dashboard', { token: admin });
    assert.equal(d.status, 200);
    const porOrigem = d.body.dados.vulnerabilidadesPorOrigem;
    assert.equal(soma(porOrigem), d.body.dados.kpis.vulnerabilidadesAbertas);

    const est = await chamar('GET', '/estacoes', { token: admin });
    assert.equal(porOrigem.estacaoRemovida, est.body.resumo.achados.estacoesRemovidas.abertos);
    assert.equal(porOrigem.estacaoRemovida, 1);
    assert.equal(porOrigem.estacao, est.body.resumo.achados.estacoes.abertos);
    const abertasNaLista = await chamar('GET', '/vulnerabilidades?status=aberta&origem=estacao-removida', { token: admin });
    assert.equal(abertasNaLista.body.resumo.total, 1);
  });

  it('Colaborador não recebe a contagem por origem', async () => {
    const d = await chamar('GET', '/dashboard', { token: colaborador });
    assert.equal(d.status, 200);
    assert.equal(d.body.dados.vulnerabilidadesPorOrigem, null);
  });

  it('origem inválida é 400, nunca uma lista que parece filtrada', async () => {
    esperaErro(await chamar('GET', '/vulnerabilidades?origem=removida', { token: admin }), 400, 'ORIGEM_INVALIDA');
    esperaErro(await chamar('GET', '/vulnerabilidades/relatorio.pdf?origem=x', { token: admin }), 400, 'ORIGEM_INVALIDA');
  });
});
