// Testes de UNIDADE do transporte SendGrid (W08, API HTTP v3). Um servidor HTTP local faz o
// papel da API do SendGrid: nenhum e-mail de verdade sai daqui e nenhuma chave real e usada.
// Regra central: so e-mail transacional sai pelo SendGrid; o da campanha (phishing simulado,
// proibido pela Email Policy da Twilio) nunca chega a ele.
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { enviarEmail } from '../../src/config/email.js';

const CHAVE = 'SG.chave-falsa-de-teste.0123456789';
type Recebido = { metodo?: string; url?: string; headers: IncomingMessage['headers']; corpo: any };
let servidor: Server;
let recebidos: Recebido[] = [];
let statusResposta = 202;
let atrasoMs = 0;
let url = '';
const salvo = { ...process.env };
const VARIAVEIS = ['NODE_ENV', 'SENDGRID_API_KEY', 'SENDGRID_API_URL', 'SENDGRID_REMETENTE', 'BREVO_API_KEY', 'EMAIL_REMETENTE', 'SMTP_HOST'];

before(async () => {
  servidor = createServer((req, res) => {
    let bruto = '';
    req.on('data', (c) => { bruto += c; });
    req.on('end', () => {
      recebidos.push({ metodo: req.method, url: req.url, headers: req.headers, corpo: JSON.parse(bruto) });
      setTimeout(() => {
        if (res.destroyed) return;
        if (statusResposta === 202) { res.writeHead(202); res.end(); return; }
        res.writeHead(statusResposta, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errors: [{ message: 'The provided authorization grant is invalid, expired, or revoked', field: null }] }));
      }, atrasoMs);
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/v3/mail/send`;
});

beforeEach(() => {
  process.env.NODE_ENV = 'development';
  process.env.SENDGRID_API_KEY = CHAVE;
  process.env.SENDGRID_API_URL = url;
  process.env.EMAIL_REMETENTE = 'Baluarte <remetente@empresa.com>';
  delete process.env.SENDGRID_REMETENTE;
  delete process.env.BREVO_API_KEY;
  delete process.env.SMTP_HOST;
});

afterEach(() => {
  recebidos = [];
  statusResposta = 202;
  atrasoMs = 0;
});

after(async () => {
  servidor.closeAllConnections();
  await new Promise<void>((ok) => servidor.close(() => ok()));
  for (const k of VARIAVEIS) {
    if (salvo[k] === undefined) delete process.env[k];
    else process.env[k] = salvo[k];
  }
});

/** Roda `fn` capturando console.log/console.error. */
async function capturandoLog<T>(fn: () => Promise<T>): Promise<{ valor: T; log: string }> {
  const [log0, err0] = [console.log, console.error];
  const linhas: string[] = [];
  console.log = console.error = (...a: unknown[]) => { linhas.push(a.map(String).join(' ')); };
  try {
    return { valor: await fn(), log: linhas.join('\n') };
  } finally {
    console.log = log0;
    console.error = err0;
  }
}

describe('transporte SendGrid (só transacional)', () => {
  it('envia o transacional pela API v3 com Bearer, remetente separado, só texto e sem rastreamento', async () => {
    assert.equal(await enviarEmail({ para: 'ana@empresa.com', assunto: 'Convite', texto: 'Olá' }, { transacional: true }), true);
    assert.equal(recebidos.length, 1);
    const [r] = recebidos;
    assert.equal(r.metodo, 'POST');
    assert.equal(r.url, '/v3/mail/send');
    assert.equal(r.headers.authorization, `Bearer ${CHAVE}`);
    assert.deepEqual(r.corpo, {
      personalizations: [{ to: [{ email: 'ana@empresa.com' }] }],
      from: { name: 'Baluarte', email: 'remetente@empresa.com' },
      subject: 'Convite',
      content: [{ type: 'text/plain', value: 'Olá' }],
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
    });
  });

  it('SENDGRID_REMETENTE, quando definido, é o remetente do SendGrid (EMAIL_REMETENTE fica para o SMTP)', async () => {
    process.env.SENDGRID_REMETENTE = 'Baluarte <nao-responda@mail.empresa.com>';
    assert.equal(await enviarEmail({ para: 'ana@empresa.com', assunto: 'A', texto: 'B' }, { transacional: true }), true);
    assert.deepEqual(recebidos[0].corpo.from, { name: 'Baluarte', email: 'nao-responda@mail.empresa.com' });
  });

  it('e-mail não marcado (o padrão) nunca vai ao SendGrid', async () => {
    const { valor } = await capturandoLog(() => enviarEmail({ para: 'ana@empresa.com', assunto: 'A', texto: 'B' }));
    assert.equal(valor, true); // caiu no console de dev
    assert.equal(recebidos.length, 0);
  });

  it('e-mail de campanha (transacional: false) não vai ao SendGrid nem com a chave definida', async () => {
    const { valor, log } = await capturandoLog(() =>
      enviarEmail({ para: 'ana@empresa.com', assunto: 'Isca', texto: 'link-da-campanha' }, { transacional: false }),
    );
    assert.equal(valor, true);
    assert.equal(recebidos.length, 0);
    assert.match(log, /link-da-campanha/); // foi para o console de dev, não para fora
  });

  it('em produção só com SendGrid, a campanha não sai e o log explica por quê (sem o link)', async () => {
    process.env.NODE_ENV = 'production';
    const { valor, log } = await capturandoLog(() =>
      enviarEmail({ para: 'ana@empresa.com', assunto: 'Isca', texto: 'link-da-campanha' }, { transacional: false }),
    );
    assert.equal(valor, false);
    assert.equal(recebidos.length, 0);
    assert.match(log, /SendGrid não leva e-mail de campanha/);
    assert.doesNotMatch(log, /link-da-campanha/);
  });

  it('em produção o transacional sai pelo SendGrid', async () => {
    process.env.NODE_ENV = 'production';
    assert.equal(await enviarEmail({ para: 'ana@empresa.com', assunto: 'Redefinição', texto: 'x' }, { transacional: true }), true);
    assert.equal(recebidos.length, 1);
  });

  it('tem prioridade sobre Brevo e SMTP para o transacional; a campanha continua no Brevo', async () => {
    process.env.SMTP_HOST = '127.0.0.1';
    // Brevo apontado para uma porta fechada: se a campanha fosse para ele, falharia sem sair daqui.
    process.env.BREVO_API_KEY = 'xkeysib-falsa';
    process.env.BREVO_API_URL = 'http://127.0.0.1:9/v3/smtp/email';
    try {
      assert.equal(await enviarEmail({ para: 'ana@empresa.com', assunto: 'A', texto: 'B' }, { transacional: true }), true);
      assert.equal(recebidos.length, 1);
      const { valor } = await capturandoLog(() => enviarEmail({ para: 'ana@empresa.com', assunto: 'Isca', texto: 'C' }));
      assert.equal(valor, false); // tentou o Brevo (porta fechada), não o SendGrid
      assert.equal(recebidos.length, 1);
    } finally {
      delete process.env.BREVO_API_URL;
    }
  });

  it('erro da API vira false, e o log tem o status sem a chave nem o conteúdo do e-mail', async () => {
    statusResposta = 401;
    const { valor, log } = await capturandoLog(() =>
      enviarEmail({ para: 'ana@empresa.com', assunto: 'Assunto', texto: 'link-secreto' }, { transacional: true }),
    );
    assert.equal(valor, false);
    assert.match(log, /SendGrid respondeu 401/);
    assert.doesNotMatch(log, /SG\.chave-falsa|link-secreto/);
  });

  it('API que não responde a tempo vira false (tempo limite de 10 s), sem lançar', async () => {
    atrasoMs = 15000;
    const inicio = Date.now();
    const { valor, log } = await capturandoLog(() =>
      enviarEmail({ para: 'ana@empresa.com', assunto: 'Lento', texto: 'x' }, { transacional: true }),
    );
    const decorrido = Date.now() - inicio;
    assert.equal(valor, false);
    assert.ok(decorrido >= 9000 && decorrido < 14000, `esperava ~10 s, levou ${decorrido} ms`);
    assert.match(log, /falha ao enviar "Lento"/);
    assert.doesNotMatch(log, /SG\.chave-falsa/);
  });

  it('API fora do ar (conexão recusada) vira false, sem lançar', async () => {
    process.env.SENDGRID_API_URL = 'http://127.0.0.1:9/v3/mail/send';
    const { valor } = await capturandoLog(() => enviarEmail({ para: 'ana@empresa.com', assunto: 'A', texto: 'B' }, { transacional: true }));
    assert.equal(valor, false);
  });
});
