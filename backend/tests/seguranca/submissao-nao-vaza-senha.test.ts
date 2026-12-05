// Pentest automatizado — #7: a pagina de login falsa NUNCA guarda a senha.
// A linha dura do cartao: ao submeter, o navegador manda so o sinal; se um cliente (ou um
// atacante) mandar a senha mesmo assim no corpo, ela NAO pode ser gravada, logada nem devolvida.
// Este teste envia um marcador secreto no corpo (em varios campos) e prova que ele nao aparece
// em lugar nenhum: nem na resposta, nem no console, nem no CampaignEvent / CampaignLinkHit /
// AuditLog, e que o CampaignEvent nao tem coluna de senha. Tambem confere que o endpoint nao
// devolve nada do que recebeu (nao serve de canal de exfiltracao) e que token alheio nao marca
// a submissao de outro.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN,
  ANALISTA,
  chamar,
  criarUsuario,
  encerrarServidor,
  iniciarServidor,
  login,
  prepararBanco,
} from '../helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../../src/app.js');
const { prisma } = await import('../../src/config/db.js');
const { caixaDeSaida } = await import('../../src/config/email.js');

const FRONTEND = 'http://localhost:5173';
const LINK = new RegExp(`${FRONTEND}/t/([0-9a-f]{64})/acesso`);

// Marcador que, se aparecer em qualquer lugar depois da submissao, denuncia um vazamento.
const SENHA = `SENHA-SECRETA-NAO-DEVE-VAZAR-${Date.now()}-${Math.random().toString(36).slice(2)}`;

let analista = '';
let ana: { id: string; email: string };
let bruno: { id: string; email: string };

before(async () => {
  await iniciarServidor(app);
  const admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  ana = await criarUsuario(admin, 'Colaborador', 'leak-ana');
  bruno = await criarUsuario(admin, 'Colaborador', 'leak-bruno');
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

async function tokensDaCampanha(dests: { id: string; email: string }[]) {
  const desde = caixaDeSaida.length;
  const r = await chamar('POST', '/campaigns', {
    token: analista,
    body: { nome: `Vazamento ${Date.now()}`, destinatarios: dests.map((d) => d.email), template: 'urgencia' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tokens = new Map<string, string>();
  for (const d of dests) {
    const e = caixaDeSaida.slice(desde).find((m) => m.para === d.email)!;
    tokens.set(d.id, e.texto.match(LINK)![1]);
  }
  return { idCampanha: r.body.dados.idCampanha as string, tokens };
}

describe('#7: a submissao do login falso nao persiste nem loga a senha', () => {
  it('a senha mandada no corpo nao aparece na resposta, no console, nem em nenhuma tabela', async () => {
    const { idCampanha, tokens } = await tokensDaCampanha([ana, bruno]);
    const token = tokens.get(ana.id)!;

    // Captura tudo o que a API imprimir durante a submissao.
    const impresso: string[] = [];
    const log = console.log;
    const errlog = console.error;
    const warn = console.warn;
    console.log = (...a: unknown[]) => void impresso.push(a.join(' '));
    console.error = (...a: unknown[]) => void impresso.push(a.join(' '));
    console.warn = (...a: unknown[]) => void impresso.push(a.join(' '));

    let r;
    try {
      // Um cliente malicioso tenta mandar a senha mesmo assim, em varios campos.
      r = await chamar('POST', `/treinamentos/link/${token}/submeter`, {
        body: { email: ana.email, senha: SENHA, password: SENHA, usuario: ana.email, extra: SENHA },
      });
    } finally {
      console.log = log;
      console.error = errlog;
      console.warn = warn;
    }

    assert.equal(r.status, 200, JSON.stringify(r.body));
    // A resposta registra o evento, mas nao devolve nada do que recebeu.
    assert.equal(r.body.dados.submetido, true);
    assert.deepEqual(Object.keys(r.body.dados).sort(), ['submetido', 'submetidoEm']);
    assert.ok(!JSON.stringify(r.body).includes(SENHA), 'a resposta nao pode conter a senha');

    // Nada da senha foi impresso em log algum.
    assert.ok(!impresso.some((l) => l.includes(SENHA)), `a senha foi para o log:\n${impresso.join('\n')}`);

    // Nenhuma linha do CampaignEvent / CampaignLinkHit / AuditLog contem a senha.
    const eventos = await prisma.campaignEvent.findMany({ where: { campaignId: idCampanha } });
    assert.ok(!JSON.stringify(eventos).includes(SENHA), 'a senha nao pode estar no CampaignEvent');
    const evento = eventos.find((e) => e.userId === ana.id)!;
    assert.ok(evento.submeteuEm, 'o evento da submissao foi registrado (so o evento)');

    const hits = await prisma.campaignLinkHit.findMany({ where: { campaignEventId: evento.id } });
    assert.ok(!JSON.stringify(hits).includes(SENHA), 'a senha nao pode estar no CampaignLinkHit');

    const auditComSenha = await prisma.auditLog.count({ where: { detalhe: { contains: SENHA } } });
    assert.equal(auditComSenha, 0, 'a senha nao pode estar na auditoria');

    // Varredura ampla: qualquer coluna de texto do banco com o marcador denuncia o vazamento.
    const ocorrencias = await prisma.$queryRawUnsafe<{ total: bigint }[]>(
      `SELECT count(*)::bigint AS total FROM (
         SELECT 1 FROM "CampaignEvent" WHERE "destinatario" = $1
         UNION ALL SELECT 1 FROM "CampaignLinkHit" WHERE "ip" = $1 OR "userAgent" = $1
         UNION ALL SELECT 1 FROM "AuditLog" WHERE "detalhe" = $1 OR "acao" = $1
       ) t`,
      SENHA,
    );
    assert.equal(Number(ocorrencias[0].total), 0, 'nenhuma coluna guarda a senha em claro');
  });

  it('o CampaignEvent nao tem nenhuma coluna de senha/credencial (nao ha onde guardar)', async () => {
    const colunas = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'CampaignEvent'`;
    const suspeitas = colunas
      .map((c) => c.column_name)
      .filter((n) => /senha|password|credenci|segredo|secret|plain/i.test(n));
    assert.deepEqual(suspeitas, [], `coluna de credencial no CampaignEvent: ${suspeitas.join(', ')}`);
  });

  it('token alheio nao marca a submissao de outro', async () => {
    const { idCampanha, tokens } = await tokensDaCampanha([ana, bruno]);
    assert.equal((await chamar('POST', `/treinamentos/link/${tokens.get(ana.id)}/submeter`)).status, 200);
    const outro = await prisma.campaignEvent.findFirstOrThrow({ where: { campaignId: idCampanha, userId: bruno.id } });
    assert.equal(outro.submeteuEm, null);
  });
});
