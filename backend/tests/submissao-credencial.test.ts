// #7: submissao do formulario de login falso. POST /treinamentos/link/:token/submeter e publico
// e idempotente (no estilo do /reportar): grava SO o evento (submeteuEm), audita
// SUBMETER_CREDENCIAL_PHISHING e alimenta a metrica "Submeteram credenciais" do funil. A senha
// digitada nunca chega ao servidor (a prova de que nada vaza esta em tests/seguranca). Banco
// isolado (helpers.ts).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ADMIN,
  ANALISTA,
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
const { caixaDeSaida } = await import('../src/config/email.js');
const { hashToken } = await import('../src/utils/tokens.js');

const FRONTEND = 'http://localhost:5173';
const LINK = new RegExp(`${FRONTEND}/t/([0-9a-f]{64})/acesso`);

let analista = '';
let ana: { id: string; email: string };
let bruno: { id: string; email: string };

before(async () => {
  await iniciarServidor(app);
  const admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  ana = await criarUsuario(admin, 'Colaborador', 'sub-ana');
  bruno = await criarUsuario(admin, 'Colaborador', 'sub-bruno');
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

function tokenDe(texto: string): string {
  const m = texto.match(LINK);
  assert.ok(m, `esperava o link /t/<token>/acesso no e-mail:\n${texto}`);
  return m[1];
}

/** Cria uma campanha e devolve o id e o token de cada destinatario. */
async function campanhaCom(destinatarios: { id: string; email: string }[]) {
  const desde = caixaDeSaida.length;
  const r = await chamar('POST', '/campaigns', {
    token: analista,
    body: { nome: `Campanha ${Date.now()}`, destinatarios: destinatarios.map((d) => d.email), template: 'urgencia' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const idCampanha = r.body.dados.idCampanha as string;
  const tokens = new Map<string, string>();
  for (const d of destinatarios) {
    const email = caixaDeSaida.slice(desde).find((e) => e.para === d.email);
    assert.ok(email, `e-mail da campanha para ${d.email}`);
    tokens.set(d.id, tokenDe(email.texto));
  }
  return { idCampanha, tokens };
}

describe('POST /treinamentos/link/:token/submeter (#7)', () => {
  it('grava submeteuEm (um por pessoa), registra o clique implicito e audita, e e idempotente', async () => {
    const { idCampanha, tokens } = await campanhaCom([ana, bruno]);
    const token = tokens.get(ana.id)!;

    const r = await chamar('POST', `/treinamentos/link/${token}/submeter`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'sucesso');
    assert.equal(r.body.dados.submetido, true);
    assert.ok(r.body.dados.submetidoEm, 'submetidoEm presente');

    const evento = await prisma.campaignEvent.findFirstOrThrow({ where: { campaignId: idCampanha, userId: ana.id } });
    assert.ok(evento.submeteuEm, 'submeteuEm gravado');
    assert.ok(evento.clicadoEm, 'submeter implica clicar: o clique e registrado');
    assert.ok(evento.abertoEm, 'abertoEm acompanha o clique');

    // Idempotente: a segunda submissao devolve a mesma data e nao duplica a auditoria.
    await sleep(5);
    const denovo = await chamar('POST', `/treinamentos/link/${token}/submeter`);
    assert.equal(denovo.status, 200);
    assert.equal(denovo.body.dados.submetidoEm, r.body.dados.submetidoEm, 'a primeira submissao vale');
    const logs = await prisma.auditLog.count({ where: { acao: 'SUBMETER_CREDENCIAL_PHISHING', usuarioId: ana.id } });
    assert.equal(logs, 1, 'uma auditoria de submissao so');

    // A submissao de uma pessoa nao marca a de outra (cada token e o seu evento).
    const outro = await prisma.campaignEvent.findFirstOrThrow({ where: { campaignId: idCampanha, userId: bruno.id } });
    assert.equal(outro.submeteuEm, null, 'token alheio nao marca submissao de outro');
  });

  it('o funil da campanha passa a contar as submissoes reais', async () => {
    const { idCampanha, tokens } = await campanhaCom([ana, bruno]);
    assert.equal((await chamar('POST', `/treinamentos/link/${tokens.get(ana.id)}/submeter`)).status, 200);

    const rel = await chamar('GET', `/campanhas/${idCampanha}`, { token: analista });
    assert.equal(rel.status, 200);
    assert.equal(rel.body.dados.funil.submeteram.valor, 1, 'uma submissao no funil');
    // Submeter implica clicar: clicados >= submeteram (monotonia do funil).
    assert.ok(rel.body.dados.funil.clicados.valor >= rel.body.dados.funil.submeteram.valor);
  });

  it('token invalido, ou o id do evento no lugar do token, da 404', async () => {
    esperaErro(await chamar('POST', `/treinamentos/link/${'a'.repeat(64)}/submeter`), 404, 'LINK_NAO_ENCONTRADO');
    esperaErro(await chamar('POST', '/treinamentos/link/nao-existe/submeter'), 404, 'LINK_NAO_ENCONTRADO');
    const { tokens } = await campanhaCom([ana]);
    const token = tokens.get(ana.id)!;
    const evento = await prisma.campaignEvent.findFirstOrThrow({ where: { tokenHash: hashToken(token) } });
    esperaErro(await chamar('POST', `/treinamentos/link/${evento.id}/submeter`), 404, 'LINK_NAO_ENCONTRADO');
  });

  it('GET no endereco de submissao nao registra nada (so o POST)', async () => {
    const { tokens } = await campanhaCom([ana]);
    const token = tokens.get(ana.id)!;
    const r = await chamar('GET', `/treinamentos/link/${token}/submeter`);
    assert.equal(r.status, 404);
    const evento = await prisma.campaignEvent.findFirstOrThrow({ where: { tokenHash: hashToken(token) } });
    assert.equal(evento.submeteuEm, null, 'o GET nao grava submissao');
  });
});
