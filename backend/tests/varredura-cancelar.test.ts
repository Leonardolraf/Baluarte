// W09 — cancelar e repetir varredura web. Cancelar: so em fila ou em andamento, status CANCELADA,
// nenhum achado, libera o ativo, auditoria. Repetir: so concluida ou cancelada, nova varredura no
// mesmo ativo com as regras do POST /scans (RN-003). Corrida com a conclusao na leitura: trava na
// linha + relogio lido depois da trava (DT10); ganha quem grava primeiro, o outro recebe 409.
// O tempo e simulado recuando `criadoEm` no banco, como em varredura.test.ts.
// Banco Postgres isolado (baluarte_test_varredura_cancelar) — ver helpers.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as esperar } from 'node:timers/promises';
import {
  ADMIN,
  ANALISTA,
  SENHA_CONTA,
  chamar,
  criarUsuario,
  encerrarServidor,
  esperaErro,
  iniciarServidor,
  login,
  prepararBanco,
} from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { DURACAO_VARREDURA_MS, TEMPO_EM_FILA_MS, ETAPA_CANCELADA } = await import('../src/services/cicloVarredura.service.js');

let analista: string;
let admin: string;
let colaborador: string;
let hostSeq = 0;

before(async () => {
  await iniciarServidor(app);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  admin = await login(ADMIN.email, ADMIN.senha);
  const conta = await criarUsuario(admin, 'Colaborador', 'w09');
  colaborador = await login(conta.email, SENHA_CONTA);
});
after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

async function novoAtivo(): Promise<{ id: string; host: string }> {
  hostSeq += 1;
  const host = `10.29.0.${hostSeq}`;
  const r = await chamar('POST', '/assets', { token: analista, body: { nome: `Ativo W09 ${hostSeq}`, tipo: 'Servidor', host } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.dados.id as string, host };
}

async function iniciar(ativoId: string): Promise<string> {
  const r = await chamar('POST', '/scans', { token: analista, body: { ativoId } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.dados.scanId as string;
}

async function recuar(scanId: string, ms: number): Promise<Date> {
  const criadoEm = new Date(Date.now() - ms);
  await prisma.scan.update({ where: { id: scanId }, data: { criadoEm } });
  return criadoEm;
}

const cancelar = (id: string, token = analista) => chamar('POST', `/scans/${id}/cancelar`, { token });
const repetir = (id: string, token = analista) => chamar('POST', `/scans/${id}/repetir`, { token });
const gravada = (id: string) =>
  prisma.scan.findUniqueOrThrow({ where: { id }, include: { _count: { select: { findings: true } } } });

describe('W09: cancelar varredura', () => {
  it('cancela em fila: 200 com a varredura no formato da lista, CANCELADA, sem achados, auditada', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    const r = await cancelar(id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.mensagem, 'Varredura cancelada');
    const d = r.body.dados;
    assert.equal(d.id, id);
    assert.equal(d.status, 'CANCELADA');
    assert.equal(d.concluidoEm, null);
    assert.ok(d.canceladoEm, 'grava o instante do cancelamento');
    assert.equal(d.progresso, 0, 'saiu da fila: 0%');
    assert.equal(d.etapa, ETAPA_CANCELADA);
    assert.equal(d.estimativaConclusao, d.canceladoEm, 'cancelada: a "estimativa" é o instante em que parou');
    assert.equal(d.asset.host, ativo.host);
    assert.equal(d._count.findings, 0);
    const lista = (await chamar('GET', '/scans', { token: analista })).body.dados.find((s: { id: string }) => s.id === id);
    assert.deepEqual(Object.keys(d).sort(), Object.keys(lista).sort());

    const reg = await prisma.auditLog.findFirst({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: id } } });
    assert.ok(reg, 'esperava CANCELAR_VARREDURA');
    assert.match(reg.detalhe ?? '', new RegExp(`no ativo ${ativo.id} \\(${ativo.host.replace(/\./g, '\\.')}\\); estava EM_FILA`));
  });

  it('cancela em andamento: o progresso fica parado e o tempo nunca a conclui nem gera achados', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    await recuar(id, TEMPO_EM_FILA_MS + (DURACAO_VARREDURA_MS - TEMPO_EM_FILA_MS) / 2);
    await chamar('GET', `/scans/${id}`, { token: analista }); // grava EM_ANDAMENTO
    const r = await cancelar(id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.dados.progresso >= 50 && r.body.dados.progresso <= 60, `progresso: ${r.body.dados.progresso}`);
    const reg = await prisma.auditLog.findFirst({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: id } } });
    assert.match(reg?.detalhe ?? '', /estava EM_ANDAMENTO$/);

    // Muito depois da duracao (criacao e cancelamento recuam juntos: o tempo passou para os dois),
    // todas as leituras que avancam o ciclo passam por ela.
    const atual = await prisma.scan.findUniqueOrThrow({ where: { id } });
    const recuo = 10 * DURACAO_VARREDURA_MS;
    await prisma.scan.update({
      where: { id },
      data: { criadoEm: new Date(atual.criadoEm.getTime() - recuo), canceladoEm: new Date(atual.canceladoEm!.getTime() - recuo) },
    });
    const antes = (await chamar('GET', '/dashboard', { token: analista })).body.dados.kpis.vulnerabilidadesAbertas as number;
    for (const rota of ['/scans', `/scans/${id}`, '/assets', '/vulnerabilidades', '/dashboard'])
      assert.equal((await chamar('GET', rota, { token: analista })).status, 200, rota);
    const depois = (await chamar('GET', '/dashboard', { token: analista })).body.dados.kpis.vulnerabilidadesAbertas as number;
    const g = await gravada(id);
    assert.equal(g.status, 'CANCELADA');
    assert.equal(g.concluidoEm, null);
    assert.equal(g._count.findings, 0);
    assert.equal(depois, antes);
    const um = (await chamar('GET', `/scans/${id}`, { token: analista })).body.dados;
    assert.equal(um.progresso, r.body.dados.progresso, 'o progresso não anda depois do cancelamento');
  });

  it('a cancelada libera o ativo para nova varredura (RN-003)', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    esperaErro(await chamar('POST', '/scans', { token: analista, body: { ativoId: ativo.id } }), 409, 'VARREDURA_EM_ANDAMENTO');
    assert.equal((await cancelar(id)).status, 200);
    const r = await chamar('POST', '/scans', { token: analista, body: { ativoId: ativo.id } });
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body.dados).sort(), ['ativoId', 'criadoEm', 'scanId', 'statusVarredura'], 'contrato do POST /scans intacto');
  });

  it('recusa cancelar de novo (409 VARREDURA_JA_CANCELADA) e cancelar concluída (409 VARREDURA_JA_CONCLUIDA)', async () => {
    const a = await novoAtivo();
    const id = await iniciar(a.id);
    await cancelar(id);
    const r = await cancelar(id);
    esperaErro(r, 409, 'VARREDURA_JA_CANCELADA');
    assert.equal(r.body.mensagem, 'A varredura já foi cancelada');

    const b = await novoAtivo();
    const concluida = await iniciar(b.id);
    await recuar(concluida, 60_000);
    await chamar('GET', '/scans', { token: analista });
    const c = await cancelar(concluida);
    esperaErro(c, 409, 'VARREDURA_JA_CONCLUIDA');
    assert.equal(c.body.mensagem, 'A varredura já foi concluída e não pode mais ser cancelada');
    assert.equal((await gravada(concluida)).status, 'CONCLUIDA');
    assert.equal(await prisma.auditLog.count({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: concluida } } }), 0);
  });

  it('vencida sem ninguém ter lido: o tempo já concluiu, então 409 e a conclusão fica gravada com os achados', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    await recuar(id, DURACAO_VARREDURA_MS + 2_000);
    assert.equal((await prisma.scan.findUniqueOrThrow({ where: { id } })).status, 'EM_FILA', 'ainda não lida');
    esperaErro(await cancelar(id), 409, 'VARREDURA_JA_CONCLUIDA');
    const g = await gravada(id);
    assert.equal(g.status, 'CONCLUIDA');
    assert.ok(g._count.findings >= 2 && g._count.findings <= 4);
  });

  it('RBAC e erros: 401 sem token, 403 Colaborador, 400 id inválido, 404 inexistente; Administrador cancela', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    esperaErro(await chamar('POST', `/scans/${id}/cancelar`), 401, 'TOKEN_AUSENTE');
    esperaErro(await cancelar(id, colaborador), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await cancelar('a.b', colaborador), 403, 'PERFIL_SEM_PERMISSAO');
    for (const invalido of ['a.b', encodeURIComponent("1' OR '1'='1"), 'x'.repeat(65)])
      esperaErro(await cancelar(invalido), 400, 'VARREDURA_ID_INVALIDO');
    esperaErro(await cancelar('scan-que-nao-existe'), 404, 'VARREDURA_NAO_ENCONTRADA');
    assert.equal((await gravada(id)).status, 'EM_FILA', 'nenhuma recusa mexeu na varredura');
    assert.equal((await cancelar(id, admin)).status, 200);
  });
});

describe('W09: repetir varredura', () => {
  it('repete a concluída: nova varredura EM_FILA no mesmo ativo, com a origem na resposta, auditada', async () => {
    const ativo = await novoAtivo();
    const origem = await iniciar(ativo.id);
    await recuar(origem, 60_000);
    const r = await repetir(origem);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.mensagem, 'Varredura enfileirada com sucesso');
    assert.deepEqual(Object.keys(r.body.dados).sort(), ['ativoId', 'criadoEm', 'repeteVarreduraId', 'scanId', 'statusVarredura']);
    assert.equal(r.body.dados.statusVarredura, 'EM_FILA');
    assert.equal(r.body.dados.ativoId, ativo.id);
    assert.equal(r.body.dados.repeteVarreduraId, origem);
    assert.notEqual(r.body.dados.scanId, origem);
    const nova = await gravada(r.body.dados.scanId);
    assert.deepEqual([nova.assetId, nova.status, nova._count.findings], [ativo.id, 'EM_FILA', 0]);
    assert.equal((await gravada(origem)).status, 'CONCLUIDA', 'a vencida concluiu antes (o repetir avança o ciclo)');
    const reg = await prisma.auditLog.findFirst({ where: { acao: 'REPETIR_VARREDURA', detalhe: { contains: nova.id } } });
    assert.equal(reg?.detalhe, `${nova.id} no ativo ${ativo.id} (${ativo.host}); repete ${origem}`);
  });

  it('repete a cancelada', async () => {
    const ativo = await novoAtivo();
    const origem = await iniciar(ativo.id);
    await cancelar(origem);
    const r = await repetir(origem);
    assert.equal(r.status, 201);
    assert.equal((await gravada(r.body.dados.scanId)).status, 'EM_FILA');
  });

  it('segue o RN-003: a própria em curso ou outra em curso no ativo → 409 VARREDURA_EM_ANDAMENTO', async () => {
    const ativo = await novoAtivo();
    const emCurso = await iniciar(ativo.id);
    const r = await repetir(emCurso);
    esperaErro(r, 409, 'VARREDURA_EM_ANDAMENTO');
    assert.equal(r.body.mensagem, 'Já existe uma varredura em andamento para este ativo');

    await cancelar(emCurso);
    await iniciar(ativo.id); // outra em curso no mesmo ativo
    esperaErro(await repetir(emCurso), 409, 'VARREDURA_EM_ANDAMENTO');
    assert.equal(await prisma.scan.count({ where: { assetId: ativo.id } }), 2);
  });

  it('ativo inativo → 422 ATIVO_INATIVO; RBAC e erros de id', async () => {
    const ativo = await novoAtivo();
    const origem = await iniciar(ativo.id);
    await cancelar(origem);
    await prisma.asset.update({ where: { id: ativo.id }, data: { status: 'Inativo' } });
    esperaErro(await repetir(origem), 422, 'ATIVO_INATIVO');
    await prisma.asset.update({ where: { id: ativo.id }, data: { status: 'Ativo' } });

    esperaErro(await chamar('POST', `/scans/${origem}/repetir`), 401, 'TOKEN_AUSENTE');
    esperaErro(await repetir(origem, colaborador), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await repetir('a.b'), 400, 'VARREDURA_ID_INVALIDO');
    esperaErro(await repetir('scan-que-nao-existe'), 404, 'VARREDURA_NAO_ENCONTRADA');
    assert.equal(await prisma.scan.count({ where: { assetId: ativo.id } }), 1, 'nenhuma recusa criou varredura');
    assert.equal((await repetir(origem, admin)).status, 201);
  });

  it('pedidos simultâneos de repetir criam uma única varredura', async () => {
    const ativo = await novoAtivo();
    const origem = await iniciar(ativo.id);
    await cancelar(origem);
    const respostas = await Promise.all(Array.from({ length: 4 }, () => repetir(origem)));
    assert.equal(respostas.filter((r) => r.status === 201).length, 1);
    for (const r of respostas.filter((x) => x.status !== 201)) esperaErro(r, 409, 'VARREDURA_EM_ANDAMENTO');
    assert.equal(await prisma.scan.count({ where: { assetId: ativo.id } }), 2);
  });
});

describe('W09: corrida entre cancelar e concluir', () => {
  it('cancelamentos simultâneos: um vence, os outros recebem 409 VARREDURA_JA_CANCELADA, uma auditoria só', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    const respostas = await Promise.all(Array.from({ length: 4 }, () => cancelar(id)));
    assert.equal(respostas.filter((r) => r.status === 200).length, 1);
    for (const r of respostas.filter((x) => x.status !== 200)) esperaErro(r, 409, 'VARREDURA_JA_CANCELADA');
    assert.equal(await prisma.auditLog.count({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: id } } }), 1);
  });

  it('a conclusão grava primeiro (linha travada): o cancelamento espera a trava e recebe 409', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    let pedido: Promise<Awaited<ReturnType<typeof cancelar>>> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Scan" WHERE id = ${id} FOR UPDATE`;
        pedido = cancelar(id);
        await esperar(400); // o cancelamento chega e fica esperando a trava
        await tx.scan.update({ where: { id }, data: { status: 'CONCLUIDA', concluidoEm: new Date() } });
      },
      { timeout: 10_000 },
    );
    esperaErro(await pedido!, 409, 'VARREDURA_JA_CONCLUIDA');
    assert.equal((await gravada(id)).status, 'CONCLUIDA');
  });

  it('DT10: o relógio é lido depois da trava — quem esperou além da duração não cancela a que o tempo concluiu', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    // Faltam 700 ms para concluir quando o pedido chega; ele espera 1,5 s pela trava.
    await recuar(id, DURACAO_VARREDURA_MS - 700);
    let pedido: Promise<Awaited<ReturnType<typeof cancelar>>> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Scan" WHERE id = ${id} FOR UPDATE`;
        pedido = cancelar(id);
        await esperar(1_500);
      },
      { timeout: 10_000 },
    );
    esperaErro(await pedido!, 409, 'VARREDURA_JA_CONCLUIDA');
    const g = await gravada(id);
    assert.equal(g.status, 'CONCLUIDA');
    assert.ok(g._count.findings >= 2, 'a conclusão ficou gravada com os achados');
  });

  it('o cancelamento grava primeiro: a conclusão concorrente sai sem achado', async () => {
    const ativo = await novoAtivo();
    const id = await iniciar(ativo.id);
    await recuar(id, DURACAO_VARREDURA_MS - 3_000);
    assert.equal((await cancelar(id)).status, 200);
    await recuar(id, 60_000);
    const respostas = await Promise.all([
      chamar('GET', '/scans', { token: analista }),
      chamar('GET', '/dashboard', { token: analista }),
      chamar('GET', '/vulnerabilidades', { token: analista }),
    ]);
    assert.ok(respostas.every((r) => r.status === 200));
    const g = await gravada(id);
    assert.deepEqual([g.status, g._count.findings, g.concluidoEm], ['CANCELADA', 0, null]);
  });

  it('rajada na fronteira da conclusão: sempre um vencedor coerente, nunca cancelada com achado', async () => {
    let canceladas = 0;
    let concluidas = 0;
    for (let rodada = 0; rodada < 12; rodada++) {
      const ativo = await novoAtivo();
      const id = await iniciar(ativo.id);
      // De 40 ms antes a 40 ms depois da conclusao, para as duas ordens acontecerem.
      await recuar(id, DURACAO_VARREDURA_MS - 40 + (rodada % 5) * 20);
      const [c, ...leituras] = await Promise.all([
        cancelar(id),
        chamar('GET', '/scans', { token: analista }),
        chamar('GET', `/scans/${id}`, { token: analista }),
        chamar('GET', '/dashboard', { token: analista }),
      ]);
      assert.ok(leituras.every((r) => r.status === 200));
      await chamar('GET', '/scans', { token: analista });
      const g = await gravada(id);
      if (c.status === 200) {
        canceladas += 1;
        assert.deepEqual([g.status, g._count.findings], ['CANCELADA', 0], `rodada ${rodada}`);
        assert.equal(c.body.dados.status, 'CANCELADA');
      } else {
        concluidas += 1;
        esperaErro(c, 409, 'VARREDURA_JA_CONCLUIDA');
        assert.equal(g.status, 'CONCLUIDA', `rodada ${rodada}`);
        assert.ok(g._count.findings >= 2 && g._count.findings <= 4, `rodada ${rodada}: ${g._count.findings}`);
      }
      const cancelamentos = await prisma.auditLog.count({ where: { acao: 'CANCELAR_VARREDURA', detalhe: { contains: id } } });
      assert.equal(cancelamentos, c.status === 200 ? 1 : 0, 'auditoria só de quem venceu');
    }
    assert.equal(canceladas + concluidas, 12);
  });
});
