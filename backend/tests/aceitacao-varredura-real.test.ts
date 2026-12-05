// Teste de ACEITACAO da varredura web REAL (W01) contra o OWASP Juice Shop, com o OWASP ZAP e o
// Nuclei de verdade. So roda com VARREDURA_REAL_ACEITACAO=1; sem ela o arquivo inteiro fica
// pulado e nem o banco e criado (como tests/aceitacao-clamd-real.test.ts). Roda DENTRO do
// conteiner do worker, na rede interna `varredura` (sem saida), com as pastas de teste montadas:
//
//   docker compose --profile varredura-real up -d --build
//   docker compose --profile varredura-real run --rm -v ./backend/tests:/app/tests:ro \
//     -e VARREDURA_REAL_ACEITACAO=1 -e TEST_DB_PREFIXO=aceite_ scanner-worker \
//     node --import tsx --test tests/aceitacao-varredura-real.test.ts
//
// Usa um banco proprio (baluarte_test_<prefixo>aceitacao_varredura_real) no Postgres do Compose,
// nunca o `baluarte`. A API sobe dentro do processo do teste numa porta efemera.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const ligado = process.env.VARREDURA_REAL_ACEITACAO === '1';
const HOST = 'juice-shop.baluarte.test';

describe('varredura real contra o Juice Shop (aceitacao)', { skip: !ligado && 'defina VARREDURA_REAL_ACEITACAO=1 (ver o cabecalho)' }, () => {
  let h: typeof import('./helpers.js');
  let prisma: (typeof import('../src/config/db.js'))['prisma'];
  let token: string;

  before(async () => {
    h = await import('./helpers.js');
    h.prepararBanco(import.meta.url);
    process.env.VARREDURA_REAL = '1';
    process.env.VARREDURA_REAL_ALVOS ||= `http://${HOST}:3000`;
    const { app } = await import('../src/app.js');
    prisma = (await import('../src/config/db.js')).prisma;
    await h.iniciarServidor(app);
    token = await h.login(h.ANALISTA.email, h.ANALISTA.senha);
  });
  after(async () => {
    await h?.encerrarServidor();
    await prisma?.$disconnect();
  });

  it('ZAP e Nuclei de verdade: conclui com achados convertidos e nota do vetor', { timeout: 45 * 60_000 }, async () => {
    const { processarProxima } = await import('../src/services/varreduraReal.service.js');
    const { notaCvss } = await import('../src/services/cvss.service.js');
    const ativo = await h.chamar('POST', '/assets', { token, body: { nome: 'OWASP Juice Shop', tipo: 'Servidor', host: HOST } });
    assert.equal(ativo.status, 201, JSON.stringify(ativo.body));
    const pedido = await h.chamar('POST', '/scans', { token, body: { ativoId: ativo.body.dados.id, modo: 'REAL' } });
    assert.equal(pedido.status, 201, JSON.stringify(pedido.body));
    const id = pedido.body.dados.scanId as string;

    assert.equal(await processarProxima(), id);
    const scan = await prisma.scan.findUniqueOrThrow({ where: { id }, include: { findings: true } });
    assert.equal(scan.status, 'CONCLUIDA', `falhou: ${scan.erro}`);
    assert.equal(scan.progresso, 100);
    assert.ok(scan.findings.length >= 2, 'o Juice Shop sem CSP e com CORS aberto sempre da ao menos 2 achados do ZAP');
    for (const f of scan.findings) {
      assert.equal(f.cvss, notaCvss(f.cvssVetor!));
      assert.match(f.categoriaOwasp, /^A(0[1-9]|10):2021 - /);
      assert.match(f.evidencia, /^(OWASP ZAP \d|Nuclei v?\d)/);
    }
    const cfgFerramentas = (process.env.VARREDURA_REAL_FERRAMENTAS || 'zap,nuclei').split(',');
    if (cfgFerramentas.includes('zap')) assert.ok(scan.findings.some((f) => f.cwe === 'CWE-693'), 'CSP ausente (regra 10038 do ZAP)');
    console.log(`[aceitacao] ${scan.findings.length} achados:`, scan.findings.map((f) => `${f.severidade} ${f.descricao.slice(0, 60)}`));
  });
});
