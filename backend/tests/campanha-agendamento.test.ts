// W05: agendamento e disparo automatico de campanhas. A campanha com `agendarPara` nao envia na
// criacao; o disparador (services/disparoCampanha.service.ts) reivindica as vencidas com
// FOR UPDATE SKIP LOCKED e envia so a quem e elegivel na hora. O relogio e injetado
// (`dispararAgendadas(agora)`): as campanhas sao agendadas para daqui a pouco no relogio real e
// disparadas com um `agora` a frente, entao a avaliacao na leitura (relogio do banco) nao as
// pega no meio do teste. Banco isolado (helpers.ts).
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN, ANALISTA, SENHA_CONTA, chamar, criarUsuario, encerrarServidor, esperaErro, iniciarServidor, login, prepararBanco,
} from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { caixaDeSaida } = await import('../src/config/email.js');
const { dispararAgendadas, disparoAutomaticoLigado, intervaloDisparoMs, INTERVALO_DISPARO_PADRAO_MS } = await import(
  '../src/services/disparoCampanha.service.js'
);

let admin = '';
let analista = '';
let pessoas: { id: string; email: string }[] = [];

const HORA = 3_600_000;
const futuro = (ms = HORA) => new Date(Date.now() + ms);

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  pessoas = [];
  for (let i = 0; i < 6; i++) pessoas.push(await criarUsuario(admin, 'Colaborador', `ag-${i}`));
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

beforeEach(async () => {
  caixaDeSaida.length = 0;
  delete process.env.CAMPANHA_LIMITE_SEM_CONFIRMACAO;
  // Cada teste comeca sem agendada pendente de outro teste: com o relogio injetado a frente,
  // ela venceria e mandaria e-mail no meio da contagem.
  await prisma.campaign.updateMany({
    where: { agendadaPara: { not: null }, disparadaEm: null, canceladaEm: null },
    data: { canceladaEm: new Date(), motivoCancelamento: 'MANUAL' },
  });
});

async function agendar(nome: string, emails: string[], quando: Date, extra: Record<string, unknown> = {}) {
  const r = await chamar('POST', '/campaigns', {
    token: analista,
    body: { nome, destinatario: emails[0], destinatarios: emails, template: 'urgencia', agendarPara: quando.toISOString(), ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.dados.idCampanha as string;
}

const detalhe = async (id: string) => {
  const r = await chamar('GET', `/campanhas/${id}`, { token: analista });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.dados;
};

const emailsPara = (email: string) => caixaDeSaida.filter((e) => e.para.toLowerCase() === email.toLowerCase()).length;

describe('agendar campanha (POST /campaigns com agendarPara)', () => {
  it('cria sem enviar: AGENDADA, eventos sem token, nenhum e-mail, auditoria com a data', async () => {
    const quando = futuro();
    const r = await chamar('POST', '/campaigns', {
      token: analista,
      body: { nome: 'Agendada simples', destinatario: pessoas[0].email, template: 'autoridade', agendarPara: quando.toISOString() },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.dados.status, 'AGENDADA');
    assert.equal(r.body.dados.emailsEnviados, 0);
    assert.equal(new Date(r.body.dados.agendadaPara).getTime(), quando.getTime());
    assert.equal(caixaDeSaida.length, 0, 'nada sai antes da hora');

    const id = r.body.dados.idCampanha;
    const eventos = await prisma.campaignEvent.findMany({ where: { campaignId: id } });
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0].tokenHash, null, 'o token so nasce no disparo');
    assert.equal(eventos[0].enviadoEm, null);

    const d = await detalhe(id);
    assert.equal(d.status, 'AGENDADA');
    assert.equal(d.disparadaEm, null);
    assert.equal(d.atrasoDisparoSegundos, null);

    const lista = await chamar('GET', '/campanhas', { token: analista });
    const item = lista.body.dados.find((c: { id: string }) => c.id === id);
    assert.equal(new Date(item.agendadaPara).getTime(), quando.getTime());

    const log = await prisma.auditLog.findFirst({ where: { acao: 'CRIAR_CAMPANHA', detalhe: { startsWith: id } } });
    assert.match(log!.detalhe!, /agendada para/);
  });

  it('sem agendarPara a campanha sai na criacao, como antes (agendadaPara nulo)', async () => {
    const r = await chamar('POST', '/campaigns', {
      token: analista, body: { nome: 'Imediata', destinatario: pessoas[0].email, template: 'urgencia' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.dados.emailsEnviados, 1);
    assert.equal(r.body.dados.agendadaPara, null);
    assert.equal((await detalhe(r.body.dados.idCampanha)).status, 'ATIVA');
  });

  it('valida a data: sem fuso ou texto -> 400; passado ou alem de 365 dias -> 422', async () => {
    const corpo = (agendarPara: unknown) => ({ nome: 'Data ruim', destinatario: pessoas[0].email, template: 'urgencia', agendarPara });
    for (const ruim of ['2030-01-01T10:00:00', 'amanha', 123, '2030-13-45T10:00:00Z'])
      esperaErro(await chamar('POST', '/campaigns', { token: analista, body: corpo(ruim) }), 400, 'AGENDAMENTO_INVALIDO');
    esperaErro(await chamar('POST', '/campaigns', { token: analista, body: corpo(new Date(Date.now() - 60_000).toISOString()) }), 422, 'AGENDAMENTO_INVALIDO');
    esperaErro(await chamar('POST', '/campaigns', { token: analista, body: corpo(futuro(366 * 24 * HORA).toISOString()) }), 422, 'AGENDAMENTO_INVALIDO');
    // Fuso explicito diferente de Z vale.
    const r = await chamar('POST', '/campaigns', { token: analista, body: corpo(`${new Date().getFullYear() + 1}-01-02T09:00:00-03:00`) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(new Date(r.body.dados.agendadaPara).toISOString(), `${new Date().getFullYear() + 1}-01-02T12:00:00.000Z`);
    await prisma.campaign.update({ where: { id: r.body.dados.idCampanha }, data: { canceladaEm: new Date(), motivoCancelamento: 'MANUAL' } });
  });

  it('a trava de envio em massa vale no agendamento (422 sem confirmar)', async () => {
    process.env.CAMPANHA_LIMITE_SEM_CONFIRMACAO = '1';
    const r = await chamar('POST', '/campaigns', {
      token: analista,
      body: { nome: 'Massa', destinatario: pessoas[0].email, destinatarios: [pessoas[0].email, pessoas[1].email], template: 'urgencia', agendarPara: futuro().toISOString() },
    });
    esperaErro(r, 422, 'CONFIRMACAO_ENVIO_EM_MASSA');
  });
});

describe('disparo automatico (dispararAgendadas)', () => {
  it('antes da hora nao dispara; na hora envia uma vez, com auditoria automatica', async () => {
    const quando = futuro();
    const id = await agendar('Dispara na hora', [pessoas[0].email, pessoas[1].email], quando);

    assert.deepEqual(
      (await dispararAgendadas(new Date(quando.getTime() - 1000))).filter((r) => r.idCampanha === id),
      [],
      'um segundo antes: nada',
    );
    const [res] = (await dispararAgendadas(new Date(quando.getTime() + 5000))).filter((r) => r.idCampanha === id);
    assert.equal(res.resultado, 'ENVIADA');
    assert.equal(res.emailsEnviados, 2);
    assert.equal(res.atrasoSegundos, 5);
    assert.equal(emailsPara(pessoas[0].email), 1);
    assert.equal(emailsPara(pessoas[1].email), 1);

    // O link do e-mail funciona: o token gerado no disparo casa com o hash gravado.
    const texto = caixaDeSaida.find((e) => e.para === pessoas[0].email)!.texto;
    const token = texto.match(/\/t\/([0-9a-f]{64})/)![1];
    const link = await chamar('GET', `/treinamentos/link/${token}`);
    assert.equal(link.status, 200, JSON.stringify(link.body));

    const d = await detalhe(id);
    assert.equal(d.status, 'ATIVA');
    assert.equal(d.atrasoDisparoSegundos, 5);
    assert.equal(new Date(d.disparadaEm).getTime(), quando.getTime() + 5000);

    const log = await prisma.auditLog.findFirst({ where: { acao: 'DISPARAR_CAMPANHA_AGENDADA', detalhe: { startsWith: id } } });
    assert.ok(log, 'disparo auditado');
    assert.equal(log!.usuarioId, null, 'sem autor: origem automatico');
    assert.match(log!.detalhe!, /2 de 2 e-mail\(s\) enviado\(s\)/);
    const consulta = await chamar('GET', '/auditoria?acao=DISPARAR_CAMPANHA_AGENDADA', { token: admin });
    assert.equal(consulta.body.dados.find((r: { detalhe: string }) => r.detalhe.startsWith(id)).origem, 'automatico');

    // Rodar de novo nao reenvia.
    await dispararAgendadas(new Date(quando.getTime() + 60_000));
    assert.equal(emailsPara(pessoas[0].email), 1);
  });

  it('disparadores em paralelo: cada campanha sai uma vez so (FOR UPDATE SKIP LOCKED)', async () => {
    const quando = futuro();
    const ids = [
      await agendar('Paralela A', [pessoas[0].email, pessoas[1].email], quando),
      await agendar('Paralela B', [pessoas[2].email, pessoas[3].email], quando),
      await agendar('Paralela C', [pessoas[4].email], quando),
    ];
    const agora = new Date(quando.getTime() + 1000);
    const rodadas = await Promise.all(Array.from({ length: 12 }, () => dispararAgendadas(agora)));
    const enviadas = rodadas.flat().filter((r) => ids.includes(r.idCampanha));
    assert.equal(enviadas.length, 3, 'cada campanha reivindicada por um disparador so');
    assert.deepEqual(new Set(enviadas.map((r) => r.idCampanha)), new Set(ids));
    for (const p of pessoas.slice(0, 5)) assert.equal(emailsPara(p.email), 1, `um e-mail para ${p.email}`);
    const logs = await prisma.auditLog.count({ where: { acao: 'DISPARAR_CAMPANHA_AGENDADA', OR: ids.map((i) => ({ detalhe: { startsWith: i } })) } });
    assert.equal(logs, 3);
  });

  it('disparo atrasado (servidor fora do ar) sai ao voltar e registra o atraso', async () => {
    const quando = futuro();
    const id = await agendar('Atrasada', [pessoas[0].email], quando);
    const [res] = (await dispararAgendadas(new Date(quando.getTime() + 2 * HORA))).filter((r) => r.idCampanha === id);
    assert.equal(res.resultado, 'ENVIADA');
    assert.equal(res.atrasoSegundos, 7200);
    assert.equal((await detalhe(id)).atrasoDisparoSegundos, 7200);
    const log = await prisma.auditLog.findFirst({ where: { acao: 'DISPARAR_CAMPANHA_AGENDADA', detalhe: { startsWith: id } } });
    assert.match(log!.detalhe!, /atraso de 7200 s/);
  });

  it('so recebe quem e elegivel NA HORA: inativado depois do agendamento fica de fora', async () => {
    const quando = futuro();
    const id = await agendar('Elegibilidade', [pessoas[0].email, pessoas[5].email], quando);
    await prisma.user.update({ where: { id: pessoas[5].id }, data: { status: 'Inativo' } });
    try {
      const [res] = (await dispararAgendadas(new Date(quando.getTime() + 1000))).filter((r) => r.idCampanha === id);
      assert.equal(res.resultado, 'ENVIADA');
      assert.equal(res.emailsEnviados, 1);
      assert.equal(res.removidos, 1);
      assert.equal(emailsPara(pessoas[5].email), 0);
      const d = await detalhe(id);
      assert.equal(d.destinatarios, 1, 'o evento de quem saiu da elegibilidade foi removido');
    } finally {
      await prisma.user.update({ where: { id: pessoas[5].id }, data: { status: 'Ativo' } });
    }
  });

  it('ninguem elegivel na hora: cancela com motivo e nao envia', async () => {
    const quando = futuro();
    const id = await agendar('Sem elegiveis', [pessoas[5].email], quando);
    await prisma.user.update({ where: { id: pessoas[5].id }, data: { status: 'Inativo' } });
    try {
      const [res] = (await dispararAgendadas(new Date(quando.getTime() + 1000))).filter((r) => r.idCampanha === id);
      assert.equal(res.resultado, 'CANCELADA');
      assert.equal(res.motivo, 'SEM_DESTINATARIOS_ELEGIVEIS');
      assert.equal(caixaDeSaida.length, 0);
      const d = await detalhe(id);
      assert.equal(d.status, 'CANCELADA');
      assert.equal(d.motivoCancelamento, 'SEM_DESTINATARIOS_ELEGIVEIS');
      const log = await prisma.auditLog.findFirst({ where: { acao: 'CANCELAR_CAMPANHA_AGENDADA', detalhe: { startsWith: id } } });
      assert.equal(log!.usuarioId, null);
    } finally {
      await prisma.user.update({ where: { id: pessoas[5].id }, data: { status: 'Ativo' } });
    }
  });

  it('trava de massa no disparo: sem confirmacao registrada, cancela; com ela, envia', async () => {
    const quando = futuro();
    const semConfirmar = await agendar('Massa sem confirmar', [pessoas[0].email, pessoas[1].email], quando);
    const confirmada = await agendar('Massa confirmada', [pessoas[2].email, pessoas[3].email], quando, { confirmarEnvioTotal: true });
    // O limite caiu entre o agendamento e o disparo: na hora nao ha quem confirme.
    process.env.CAMPANHA_LIMITE_SEM_CONFIRMACAO = '1';
    const res = (await dispararAgendadas(new Date(quando.getTime() + 1000))).filter((r) => [semConfirmar, confirmada].includes(r.idCampanha));
    const por = Object.fromEntries(res.map((r) => [r.idCampanha, r]));
    assert.equal(por[semConfirmar].resultado, 'CANCELADA');
    assert.equal(por[semConfirmar].motivo, 'CONFIRMACAO_ENVIO_EM_MASSA');
    assert.equal(por[confirmada].resultado, 'ENVIADA');
    assert.equal(emailsPara(pessoas[0].email), 0);
    assert.equal(emailsPara(pessoas[2].email), 1);
  });

  it('a leitura dispara a campanha vencida (fallback do plano B serverless)', async () => {
    const id = await agendar('Pela leitura', [pessoas[1].email], futuro());
    // Vence agora no relogio do banco (a leitura usa o relogio real).
    await prisma.campaign.update({ where: { id }, data: { agendadaPara: new Date(Date.now() - 60_000) } });
    const r = await chamar('GET', '/campanhas', { token: analista });
    assert.equal(r.status, 200);
    assert.equal(r.body.dados.find((c: { id: string }) => c.id === id).status, 'ATIVA');
    assert.equal(emailsPara(pessoas[1].email), 1);
    const d = await detalhe(id);
    assert.ok(d.atrasoDisparoSegundos >= 60, 'atraso medido pelo relogio do banco');
  });

  it('worker: ligado por padrao, CAMPANHA_DISPARO_AUTOMATICO=0 desliga; intervalo padrao de 30 s', () => {
    const antes = process.env.CAMPANHA_DISPARO_AUTOMATICO;
    try {
      delete process.env.CAMPANHA_DISPARO_AUTOMATICO;
      assert.equal(disparoAutomaticoLigado(), true);
      for (const v of ['0', 'false', 'off']) {
        process.env.CAMPANHA_DISPARO_AUTOMATICO = v;
        assert.equal(disparoAutomaticoLigado(), false);
      }
      process.env.CAMPANHA_DISPARO_AUTOMATICO = '1';
      assert.equal(disparoAutomaticoLigado(), true);
    } finally {
      if (antes === undefined) delete process.env.CAMPANHA_DISPARO_AUTOMATICO;
      else process.env.CAMPANHA_DISPARO_AUTOMATICO = antes;
    }
    delete process.env.CAMPANHA_DISPARO_INTERVALO_MS;
    assert.equal(intervaloDisparoMs(), INTERVALO_DISPARO_PADRAO_MS);
  });
});

describe('editar e cancelar antes do horario', () => {
  it('PATCH remarca, muda nome e template; depois do disparo responde 409', async () => {
    const id = await agendar('Para editar', [pessoas[0].email], futuro());
    const nova = futuro(2 * HORA);
    const r = await chamar('PATCH', `/campanhas/${id}`, {
      token: analista, body: { nome: 'Editada', template: 'curiosidade', agendarPara: nova.toISOString() },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.nome, 'Editada');
    assert.equal(r.body.dados.template, 'curiosidade');
    assert.equal(new Date(r.body.dados.agendadaPara).getTime(), nova.getTime());
    assert.ok(await prisma.auditLog.findFirst({ where: { acao: 'EDITAR_CAMPANHA_AGENDADA', detalhe: { startsWith: id } } }));

    // Na data antiga nao sai mais; na nova, sai.
    assert.equal((await dispararAgendadas(futuro(1.5 * HORA))).filter((x) => x.idCampanha === id).length, 0);
    assert.equal((await dispararAgendadas(new Date(nova.getTime() + 1000))).filter((x) => x.idCampanha === id).length, 1);

    esperaErro(await chamar('PATCH', `/campanhas/${id}`, { token: analista, body: { nome: 'Tarde demais' } }), 409, 'CAMPANHA_JA_DISPARADA');
    esperaErro(await chamar('POST', `/campanhas/${id}/cancelamento`, { token: analista }), 409, 'CAMPANHA_JA_DISPARADA');
  });

  it('PATCH valida a entrada e recusa campanha imediata ou inexistente', async () => {
    const id = await agendar('Validar edicao', [pessoas[0].email], futuro());
    esperaErro(await chamar('PATCH', `/campanhas/${id}`, { token: analista, body: {} }), 400, 'EDICAO_VAZIA');
    esperaErro(await chamar('PATCH', `/campanhas/${id}`, { token: analista, body: { template: 'xpto' } }), 400, 'TEMPLATE_OBRIGATORIO');
    esperaErro(await chamar('PATCH', `/campanhas/${id}`, { token: analista, body: { agendarPara: '2020-01-01T00:00:00Z' } }), 422, 'AGENDAMENTO_INVALIDO');
    esperaErro(await chamar('PATCH', '/campanhas/nao-existe', { token: analista, body: { nome: 'x' } }), 404, 'CAMPANHA_NAO_ENCONTRADA');
    const imediata = await chamar('POST', '/campaigns', { token: analista, body: { nome: 'Imediata 2', destinatario: pessoas[0].email, template: 'urgencia' } });
    esperaErro(await chamar('PATCH', `/campanhas/${imediata.body.dados.idCampanha}`, { token: analista, body: { nome: 'x' } }), 409, 'CAMPANHA_SEM_AGENDAMENTO');
    esperaErro(await chamar('POST', `/campanhas/${imediata.body.dados.idCampanha}/cancelamento`, { token: analista }), 409, 'CAMPANHA_SEM_AGENDAMENTO');
  });

  it('cancelar: CANCELADA, nao dispara depois, segundo cancelamento 409', async () => {
    const quando = futuro();
    const id = await agendar('Para cancelar', [pessoas[0].email], quando);
    const r = await chamar('POST', `/campanhas/${id}/cancelamento`, { token: analista });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.status, 'CANCELADA');
    assert.equal(r.body.dados.motivoCancelamento, 'MANUAL');
    assert.equal((await dispararAgendadas(new Date(quando.getTime() + 1000))).filter((x) => x.idCampanha === id).length, 0);
    assert.equal(caixaDeSaida.length, 0);
    esperaErro(await chamar('POST', `/campanhas/${id}/cancelamento`, { token: analista }), 409, 'CAMPANHA_CANCELADA');
    esperaErro(await chamar('PATCH', `/campanhas/${id}`, { token: analista, body: { nome: 'x' } }), 409, 'CAMPANHA_CANCELADA');
    const log = await prisma.auditLog.findFirst({ where: { acao: 'CANCELAR_CAMPANHA_AGENDADA', detalhe: { startsWith: id } } });
    assert.ok(log?.usuarioId, 'cancelamento manual tem autor');
  });

  it('cancelar e disparar ao mesmo tempo: ou envia ou cancela, nunca os dois', async () => {
    for (let i = 0; i < 5; i++) {
      caixaDeSaida.length = 0;
      const quando = futuro();
      const id = await agendar(`Corrida ${i}`, [pessoas[i % 5].email], quando);
      const [disparos, cancelamento] = await Promise.all([
        dispararAgendadas(new Date(quando.getTime() + 1000)),
        chamar('POST', `/campanhas/${id}/cancelamento`, { token: analista }),
      ]);
      const enviou = disparos.some((x) => x.idCampanha === id && x.resultado === 'ENVIADA');
      const c = await prisma.campaign.findUniqueOrThrow({ where: { id } });
      if (enviou) {
        esperaErro(cancelamento, 409, 'CAMPANHA_JA_DISPARADA');
        assert.equal(c.canceladaEm, null);
        assert.equal(caixaDeSaida.length, 1);
      } else {
        assert.equal(cancelamento.status, 200, JSON.stringify(cancelamento.body));
        assert.equal(c.disparadaEm, null);
        assert.equal(caixaDeSaida.length, 0);
      }
    }
  });

  it('RBAC: Colaborador nao edita nem cancela', async () => {
    const id = await agendar('RBAC', [pessoas[0].email], futuro());
    const colab = await login(pessoas[1].email, SENHA_CONTA);
    assert.equal((await chamar('PATCH', `/campanhas/${id}`, { token: colab, body: { nome: 'x' } })).status, 403);
    assert.equal((await chamar('POST', `/campanhas/${id}/cancelamento`, { token: colab })).status, 403);
  });

  it('o destinatario nao ve o treinamento de campanha que ainda nao saiu', async () => {
    const id = await agendar('Ainda nao saiu', [pessoas[2].email], futuro());
    const evento = await prisma.campaignEvent.findFirstOrThrow({ where: { campaignId: id } });
    const colab = await login(pessoas[2].email, SENHA_CONTA);
    esperaErro(await chamar('GET', `/treinamentos/${evento.id}`, { token: colab }), 404, 'TREINAMENTO_NAO_ENCONTRADO');
  });
});
