// W01 — varredura web REAL ao lado da simulada: pedido pela API (POST /scans com modo REAL),
// allowlist, worker (services/varreduraReal.service.ts) com um OWASP ZAP FALSO em HTTP local (o
// cliente HTTP do ZAP e o de verdade) e um Nuclei falso injetado, progresso gravado, falhas
// (scanner fora do ar, alvo tirado da allowlist, worker abandonado) e RN-003. Nenhum scanner real
// e nenhuma rede externa: o teste de aceitacao contra o Juice Shop e tests/aceitacao-varredura-real.test.ts.
// Banco Postgres isolado (baluarte_test_varredura_real) — ver helpers.ts.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { ANALISTA, chamar, encerrarServidor, esperaErro, iniciarServidor, login, prepararBanco } from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { clienteZap, FalhaScanner } = await import('../src/config/scannerReal.js');
const servico = await import('../src/services/varreduraReal.service.js');
const { notaCvss } = await import('../src/services/cvss.service.js');

// Host de ativo e unico: cada teste usa um alvo seu, todos na allowlist (as de outros nao).
const QTD_ALVOS = 40;
const hostDe = (n: number) => `alvo-${n}.baluarte.test`;
const urlDe = (n: number) => `http://${hostDe(n)}:3000`;
const ALLOWLIST = Array.from({ length: QTD_ALVOS }, (_, i) => urlDe(i + 1)).join(',');
const ALVO = 'http://juice-shop.baluarte.test:3000'; // so para reescrever as URLs da fixture
const CHAVE_ZAP = 'chave-de-teste-do-zap';

// ---- ZAP falso ---------------------------------------------------------------------------
const alertasReais = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/varredura-real/zap-2.17.0-juice-shop-alertas.json', import.meta.url)), 'utf8'),
).alerts.map((a: Record<string, unknown>) => JSON.parse(JSON.stringify(a).replaceAll('http://juice-shop:3000', ALVO)));
let pedidosZap: URL[] = [];
let spiderPassos = [0, 40, 100];
let passivoPassos = [3, 1, 0];
let zapFalso: Server;

function responderZap(caminho: string): unknown {
  if (caminho === 'core/view/version') return { version: '2.17.0' };
  if (caminho === 'spider/view/status') return { status: String(spiderPassos.length > 1 ? spiderPassos.shift() : spiderPassos[0]) };
  if (caminho === 'pscan/view/recordsToScan') return { recordsToScan: String(passivoPassos.length > 1 ? passivoPassos.shift() : passivoPassos[0]) };
  if (caminho === 'spider/action/scan') return { scan: '7' };
  if (caminho === 'alert/view/alerts') return { alerts: alertasReais };
  return { Result: 'OK' };
}

// ---- Nuclei falso --------------------------------------------------------------------------
type Varrer = (url: string, prazoMs: number, aoLinha: (l: string) => void) => Promise<{ versao: string; saida: string }>;
let varrerNuclei: Varrer;
const RESULTADO_NUCLEI = JSON.stringify({
  'template-id': 'exposed-ftp-dir',
  'matched-at': `${ALVO}/ftp`,
  host: ALVO,
  info: { name: 'Diretório FTP exposto', severity: 'medium', tags: ['exposure'], classification: { 'cwe-id': ['cwe-548'] } },
});
const nucleiFalso = {
  versao: async () => 'v3.11.1',
  varrer: (url: string, prazoMs: number, aoLinha: (l: string) => void) => varrerNuclei(url, prazoMs, aoLinha),
};
const scanners = { zap: clienteZap, nuclei: nucleiFalso };

let analista: string;
let seq = 0;

before(async () => {
  zapFalso = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://zap');
    pedidosZap.push(url);
    if (req.headers['x-zap-api-key'] !== CHAVE_ZAP) {
      res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'bad_api_key', message: 'Chave errada' }));
      return;
    }
    const caminho = url.pathname.replace(/^\/JSON\//, '').replace(/\/$/, '');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(responderZap(caminho)));
  });
  await new Promise<void>((r) => zapFalso.listen(0, '127.0.0.1', r));
  process.env.ZAP_API_URL = `http://127.0.0.1:${(zapFalso.address() as AddressInfo).port}`;
  process.env.ZAP_API_KEY = CHAVE_ZAP;
  process.env.VARREDURA_REAL_SONDAGEM_MS = '5';
  await iniciarServidor(app);
  analista = await login(ANALISTA.email, ANALISTA.senha);
});
after(async () => {
  await encerrarServidor();
  await new Promise((r) => zapFalso.close(r));
  await prisma.$disconnect();
});
beforeEach(() => {
  process.env.VARREDURA_REAL = '1';
  process.env.VARREDURA_REAL_ALVOS = ALLOWLIST;
  delete process.env.VARREDURA_REAL_FERRAMENTAS;
  pedidosZap = [];
  spiderPassos = [0, 40, 100];
  passivoPassos = [3, 1, 0];
  varrerNuclei = async (_u, _p, aoLinha) => {
    aoLinha('{"percent":"50","requests":"10","errors":"0"}');
    return { versao: 'v3.11.1', saida: `${RESULTADO_NUCLEI}\n` };
  };
  servico.reiniciarEstado();
});

/** Ativo novo; `host` padrao e o proximo alvo autorizado (ultimoAlvo guarda a URL dele). */
let ultimoAlvo = '';
async function novoAtivo(host?: string): Promise<string> {
  seq += 1;
  if (!host) {
    assert.ok(seq <= QTD_ALVOS, 'aumente QTD_ALVOS');
    host = hostDe(seq);
    ultimoAlvo = urlDe(seq);
  }
  const r = await chamar('POST', '/assets', { token: analista, body: { nome: `Ativo W01 ${seq}`, tipo: 'Servidor', host } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.dados.id as string;
}

async function pedirReal(ativoId: string): Promise<string> {
  const r = await chamar('POST', '/scans', { token: analista, body: { ativoId, modo: 'REAL' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.dados.scanId as string;
}

async function lerScan(id: string) {
  const r = await chamar('GET', `/scans/${id}`, { token: analista });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.dados;
}

/** Um ativo por teste, mas o worker pega a mais antiga da fila: esvazia antes. */
async function esvaziarFila(): Promise<void> {
  await prisma.scan.updateMany({ where: { modo: 'REAL', status: { in: ['EM_FILA', 'EM_ANDAMENTO'] } }, data: { status: 'FALHOU', erro: 'limpeza do teste' } });
}

describe('pedido de varredura real (POST /scans)', () => {
  it('desligado por omissao: 422 VARREDURA_REAL_DESLIGADA, nada criado', async () => {
    delete process.env.VARREDURA_REAL;
    const ativoId = await novoAtivo();
    const antes = await prisma.scan.count();
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId, modo: 'REAL' } }), 422, 'VARREDURA_REAL_DESLIGADA');
    assert.equal(await prisma.scan.count(), antes);
  });

  it('host fora da allowlist: 403 ALVO_NAO_AUTORIZADO (nunca varre terceiros)', async () => {
    const ativoId = await novoAtivo('outro-site.baluarte.test');
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId, modo: 'REAL' } }), 403, 'ALVO_NAO_AUTORIZADO');
    process.env.VARREDURA_REAL_ALVOS = '';
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId: await novoAtivo(), modo: 'REAL' } }), 403, 'ALVO_NAO_AUTORIZADO');
  });

  it('allowlist fora do formato: 503 VARREDURA_REAL_MAL_CONFIGURADA', async () => {
    process.env.VARREDURA_REAL_ALVOS = `${urlDe(1)}/admin`;
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId: await novoAtivo(), modo: 'REAL' } }), 503, 'VARREDURA_REAL_MAL_CONFIGURADA');
  });

  it('modo invalido: 400 MODO_INVALIDO; ativoId continua sendo conferido antes (contrato)', async () => {
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId: await novoAtivo(), modo: 'real!' } }), 400, 'MODO_INVALIDO');
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { modo: 'nada' } }), 400, 'ATIVO_OBRIGATORIO');
  });

  it('resposta igual a da simulada (EM_FILA, mesmos campos) e auditoria marca o modo', async () => {
    await esvaziarFila();
    const ativoId = await novoAtivo();
    const r = await chamar('POST', '/scans', { token: analista, body: { ativoId, modo: 'REAL' } });
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body.dados).sort(), ['ativoId', 'criadoEm', 'scanId', 'statusVarredura']);
    assert.equal(r.body.dados.statusVarredura, 'EM_FILA');
    const log = await prisma.auditLog.findFirst({ where: { acao: 'INICIAR_VARREDURA' }, orderBy: { sequencia: 'desc' } });
    assert.match(log!.detalhe!, /\[modo REAL\]$/);
    // RN-003 vale para a real tambem.
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId } }), 409, 'VARREDURA_EM_ANDAMENTO');
  });

  it('a leitura nunca conclui a real pelo tempo (nada de achado do catalogo)', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    await prisma.scan.update({ where: { id }, data: { criadoEm: new Date(Date.now() - 3_600_000) } });
    const lida = await lerScan(id);
    assert.equal(lida.status, 'EM_FILA');
    assert.equal(lida.modo, 'REAL');
    assert.equal(lida.etapa, 'Na fila (worker)');
    assert.equal(lida.estimativaConclusao, null);
    assert.equal(await prisma.finding.count({ where: { scanId: id } }), 0);
  });

  it('GET /scans/configuracao diz se o modo real esta ligado e para quais hosts', async () => {
    let r = await chamar('GET', '/scans/configuracao', { token: analista });
    assert.equal(r.body.dados.modoReal, true);
    assert.deepEqual(r.body.dados.ferramentas, ['zap', 'nuclei']);
    assert.equal(r.body.dados.hostsAutorizados.length, QTD_ALVOS);
    assert.equal(r.body.dados.hostsAutorizados[0], hostDe(1));
    delete process.env.VARREDURA_REAL;
    r = await chamar('GET', '/scans/configuracao', { token: analista });
    assert.deepEqual(r.body.dados, { modoReal: false, ferramentas: [], hostsAutorizados: [] });
  });
});

describe('worker', () => {
  it('fila vazia: nada a fazer', async () => {
    await esvaziarFila();
    assert.equal(await servico.processarProxima(scanners), null);
  });

  it('ZAP + Nuclei: progresso real gravado, achados convertidos, historico e auditoria', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    const vistos: Array<{ progresso: number; etapa: string }> = [];
    varrerNuclei = async (url, _p, aoLinha) => {
      assert.equal(url, ultimoAlvo, 'a URL e a da allowlist');
      aoLinha('{"percent":"50","requests":"10","errors":"0"}');
      const meio = await lerScan(id);
      vistos.push({ progresso: meio.progresso, etapa: meio.etapa });
      return { versao: 'v3.11.1', saida: `${RESULTADO_NUCLEI}\n{"percent":"100"}\n` };
    };
    assert.equal(await servico.processarProxima(scanners), id);

    // Durante o Nuclei a API ja mostrava a etapa e o progresso que o worker gravou.
    assert.equal(vistos[0].etapa, 'Nuclei: testando modelos');
    assert.ok(vistos[0].progresso >= 50 && vistos[0].progresso < 95, String(vistos[0].progresso));

    const fim = await lerScan(id);
    assert.equal(fim.status, 'CONCLUIDA');
    assert.equal(fim.progresso, 100);
    assert.equal(fim.etapa, 'Concluída');
    assert.ok(fim.concluidoEm);
    assert.equal(fim._count.findings, 3, 'CORS e CSP do ZAP + 1 do Nuclei');

    const achados = await prisma.finding.findMany({ where: { scanId: id } });
    for (const a of achados) assert.equal(a.cvss, notaCvss(a.cvssVetor!), 'nota sempre do vetor');
    const ftp = achados.find((a) => a.descricao.startsWith('Diretório FTP exposto'))!;
    assert.equal(ftp.cwe, 'CWE-548');
    assert.equal(ftp.categoriaOwasp, 'A01:2021 - Broken Access Control');
    assert.match(ftp.evidencia, /^Nuclei v3\.11\.1, modelo exposed-ftp-dir/);
    assert.equal(await prisma.findingStatusChange.count({ where: { findingId: { in: achados.map((a) => a.id) } } }), 3);

    // O ZAP so foi apontado para a URL autorizada, numa sessao nova, com o contexto restrito a ela.
    const caminhos = pedidosZap.map((u) => u.pathname);
    assert.ok(caminhos.indexOf('/JSON/core/action/newSession/') < caminhos.indexOf('/JSON/spider/action/scan/'));
    const contexto = pedidosZap.find((u) => u.pathname === '/JSON/context/action/includeInContext/')!;
    assert.equal(contexto.searchParams.get('regex'), `^${ultimoAlvo.replaceAll('.', '\\.')}(/.*)?$`);
    assert.ok(pedidosZap.every((u) => !u.search.includes(CHAVE_ZAP)), 'a chave do ZAP nunca vai na URL');
    const alvosTocados = pedidosZap.map((u) => u.searchParams.get('url') ?? u.searchParams.get('baseurl')).filter(Boolean);
    assert.ok(alvosTocados.length > 0 && alvosTocados.every((u) => u === ultimoAlvo));

    const log = await prisma.auditLog.findFirst({ where: { acao: 'CONCLUIR_VARREDURA_REAL' }, orderBy: { sequencia: 'desc' } });
    assert.equal(log!.usuarioId, null, 'acao automatica do worker');
    assert.match(log!.detalhe!, new RegExp(`^${id} .*: 3 achados`));

    // Terminou: o ativo aceita outra varredura (RN-003).
    const ativoId = (await prisma.scan.findUniqueOrThrow({ where: { id } })).assetId;
    assert.equal((await chamar('POST', '/scans', { token: analista, body: { ativoId } })).status, 201);
  });

  it('so o Nuclei ligado: o ZAP nem e chamado', async () => {
    await esvaziarFila();
    process.env.VARREDURA_REAL_FERRAMENTAS = 'nuclei';
    const id = await pedirReal(await novoAtivo());
    await servico.processarProxima(scanners);
    assert.equal(pedidosZap.length, 0);
    assert.equal((await lerScan(id))._count.findings, 1);
  });

  it('scanner falha: FALHOU com o motivo, nenhum achado, ativo liberado', async () => {
    await esvaziarFila();
    const ativoId = await novoAtivo();
    const id = await pedirReal(ativoId);
    varrerNuclei = async () => {
      throw new FalhaScanner('Nuclei terminou em 22% dos testes (alvo instável ou fora do ar): varredura incompleta, nada foi registrado');
    };
    await servico.processarProxima(scanners);
    const lida = await lerScan(id);
    assert.equal(lida.status, 'FALHOU');
    assert.equal(lida.etapa, 'Falhou');
    assert.match(lida.erro, /22% dos testes/);
    assert.equal(await prisma.finding.count({ where: { scanId: id } }), 0, 'falha nunca vira "sem achados" com achado parcial');
    const log = await prisma.auditLog.findFirst({ where: { acao: 'FALHA_VARREDURA_REAL' }, orderBy: { sequencia: 'desc' } });
    assert.match(log!.detalhe!, /22% dos testes/);
    assert.equal((await chamar('POST', '/scans', { token: analista, body: { ativoId, modo: 'REAL' } })).status, 201);
  });

  it('ZAP com chave errada: FALHOU (resposta do ZAP no motivo)', async () => {
    await esvaziarFila();
    process.env.ZAP_API_KEY = 'outra';
    try {
      const id = await pedirReal(await novoAtivo());
      await servico.processarProxima(scanners);
      const lida = await lerScan(id);
      assert.equal(lida.status, 'FALHOU');
      assert.match(lida.erro, /OWASP ZAP recusou core\/view\/version: Chave errada/);
    } finally {
      process.env.ZAP_API_KEY = CHAVE_ZAP;
    }
  });

  it('host tirado da allowlist depois do pedido: FALHOU sem tocar nos scanners', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    process.env.VARREDURA_REAL_ALVOS = 'http://outro.baluarte.test';
    let nucleiChamado = false;
    varrerNuclei = async () => {
      nucleiChamado = true;
      return { versao: 'v', saida: '' };
    };
    await servico.processarProxima(scanners);
    const lida = await lerScan(id);
    assert.equal(lida.status, 'FALHOU');
    assert.match(lida.erro, /^Alvo não autorizado/);
    assert.equal(pedidosZap.length, 0);
    assert.equal(nucleiChamado, false);
  });

  it('worker encerrado no meio: FALHOU "worker encerrado"', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    varrerNuclei = async () => {
      servico.pedirEncerramento();
      return { versao: 'v', saida: RESULTADO_NUCLEI };
    };
    await servico.processarProxima(scanners);
    const lida = await lerScan(id);
    assert.equal(lida.status, 'FALHOU');
    assert.match(lida.erro, /worker foi encerrado/);
    assert.equal(lida._count.findings, 0);
  });

  it('sem heartbeat: a varredura em andamento vira FALHOU (abandonada) e o ativo e liberado', async () => {
    await esvaziarFila();
    const ativoId = await novoAtivo();
    const id = await pedirReal(ativoId);
    await prisma.scan.update({ where: { id }, data: { status: 'EM_ANDAMENTO', atualizadoEm: new Date(Date.now() - 11 * 60_000) } });
    assert.equal(await servico.recuperarAbandonadas(), 1);
    const lida = await lerScan(id);
    assert.equal(lida.status, 'FALHOU');
    assert.match(lida.erro, /worker parou de responder/);
    // Heartbeat recente nao e abandono.
    const outro = await pedirReal(await novoAtivo());
    await prisma.scan.update({ where: { id: outro }, data: { status: 'EM_ANDAMENTO', atualizadoEm: new Date() } });
    assert.equal(await servico.recuperarAbandonadas(), 0);
  });

  it('banco recusa FALHOU na simulada (CHECK) e progresso fora de 0..100', async () => {
    const simulada = await prisma.scan.create({ data: { assetId: await novoAtivo('10.31.0.1'), status: 'EM_FILA' } });
    await assert.rejects(prisma.scan.update({ where: { id: simulada.id }, data: { status: 'FALHOU' } }), /Scan_falhou_real_check/);
    await assert.rejects(prisma.scan.update({ where: { id: simulada.id }, data: { progresso: 101 } }), /Scan_progresso_check/);
    await assert.rejects(prisma.scan.update({ where: { id: simulada.id }, data: { modo: 'OUTRO' } }), /Scan_modo_check/);
  });
});

// W09 — cancelar e repetir a varredura REAL: o cancelamento e pelo status, e o worker so grava
// varredura em andamento, entao a cancelada no meio para o worker sem achado nem registro de falha.
describe('W09: cancelar e repetir a real', () => {
  const cancelar = (id: string) => chamar('POST', `/scans/${id}/cancelar`, { token: analista });
  const repetir = (id: string) => chamar('POST', `/scans/${id}/repetir`, { token: analista });

  it('cancelada na fila: o worker nao a pega, e o tempo nao a conclui', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    await prisma.scan.update({ where: { id }, data: { criadoEm: new Date(Date.now() - 10 * 60_000) } });
    const r = await cancelar(id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.status, 'CANCELADA', 'na real o tempo nao conclui: cancela mesmo antiga');
    assert.equal(r.body.dados.modo, 'REAL');
    assert.equal(r.body.dados.etapa, 'Cancelada');
    assert.equal(await servico.processarProxima(scanners), null);
    const reg = await prisma.auditLog.findFirst({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: id } } });
    assert.match(reg?.detalhe ?? '', /estava EM_FILA \[modo REAL\]$/);
  });

  it('cancelada no meio do Nuclei: o worker para, nada e gravado, nenhuma falha registrada', async () => {
    await esvaziarFila();
    const id = await pedirReal(await novoAtivo());
    let respostaCancelar: Awaited<ReturnType<typeof cancelar>> | undefined;
    varrerNuclei = async (_u, _p, aoLinha) => {
      aoLinha('{"percent":"50","requests":"10","errors":"0"}');
      respostaCancelar = await cancelar(id);
      return { versao: 'v3.11.1', saida: `${RESULTADO_NUCLEI}\n` };
    };
    assert.equal(await servico.processarProxima(scanners), id);
    assert.equal(respostaCancelar?.status, 200, JSON.stringify(respostaCancelar?.body));
    const progressoNoCancelamento = respostaCancelar!.body.dados.progresso as number;
    assert.ok(progressoNoCancelamento > 0 && progressoNoCancelamento < 100, `progresso: ${progressoNoCancelamento}`);

    const lida = await lerScan(id);
    assert.equal(lida.status, 'CANCELADA');
    assert.equal(lida.concluidoEm, null);
    assert.equal(lida.erro, null);
    assert.equal(lida._count.findings, 0, 'o worker nao grava achado na cancelada');
    assert.equal(lida.progresso, progressoNoCancelamento, 'o progresso fica onde estava');
    assert.equal(await prisma.auditLog.count({ where: { acao: { in: ['FALHA_VARREDURA_REAL', 'CONCLUIR_VARREDURA_REAL'] }, detalhe: { contains: id } } }), 0);
  });

  it('nao cancela a que falhou (409 VARREDURA_JA_FALHOU); repete no modo real, com a allowlist', async () => {
    await esvaziarFila();
    const ativoId = await novoAtivo();
    const id = await pedirReal(ativoId);
    varrerNuclei = async () => {
      throw new FalhaScanner('Nuclei fora do ar');
    };
    await servico.processarProxima(scanners);
    const r = await cancelar(id);
    esperaErro(r, 409, 'VARREDURA_JA_FALHOU');
    assert.equal(r.body.mensagem, 'A varredura já terminou com falha e não pode mais ser cancelada');

    process.env.VARREDURA_REAL = '0';
    esperaErro(await repetir(id), 422, 'VARREDURA_REAL_DESLIGADA');
    process.env.VARREDURA_REAL = '1';
    const nova = await repetir(id);
    assert.equal(nova.status, 201, JSON.stringify(nova.body));
    assert.equal(nova.body.dados.repeteVarreduraId, id);
    const gravada = await prisma.scan.findUniqueOrThrow({ where: { id: nova.body.dados.scanId } });
    assert.deepEqual([gravada.modo, gravada.status, gravada.assetId], ['REAL', 'EM_FILA', ativoId]);
    const reg = await prisma.auditLog.findFirst({ where: { acao: 'REPETIR_VARREDURA', detalhe: { contains: gravada.id } } });
    assert.match(reg?.detalhe ?? '', new RegExp(`repete ${id} \\[modo REAL\\]$`));
  });
});
