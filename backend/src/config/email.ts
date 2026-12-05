import nodemailer, { type Transporter } from 'nodemailer';

// Envio de e-mail da plataforma (convite, redefinicao de senha, e-mail simulado da campanha).
// Transportes, nesta ordem de escolha:
//  - memoria: NODE_ENV=test. Os testes leem os e-mails em `caixaDeSaida`.
//  - sendgrid: SENDGRID_API_KEY definida E e-mail marcado como transacional (W08). API HTTP v3
//             do SendGrid. So os e-mails de conta (convite, redefinicao, aviso de senha) podem
//             sair por ele: a Email Policy da Twilio proibe "simulated phishing" e conteudo que
//             engane o destinatario, entao o e-mail da campanha NUNCA passa pelo SendGrid e
//             segue para o transporte abaixo (Brevo/SMTP). O padrao e nao transacional: quem
//             esquecer de marcar cai no SMTP, nunca no SendGrid.
//  - brevo:   BREVO_API_KEY definida. API HTTPS do Brevo; usado onde o provedor bloqueia
//             as portas de SMTP (Railway Hobby, Render gratis bloqueiam 25/465/587).
//  - smtp:    SMTP_HOST definido. Em dev e o Mailpit do Docker Compose (nada sai da
//             maquina); na Vercel, o SMTP do Gmail.
//  - console: nada configurado, fora de producao. Imprime o e-mail inteiro no log da API.
// Em producao sem transporte nada e enviado nem impresso (o link nunca vai para o log).

export interface Email {
  para: string;
  assunto: string;
  texto: string;
}

export interface OpcoesEnvio {
  /**
   * E-mail de conta, sobre uma acao da propria pessoa ou da administracao da conta dela
   * (convite, redefinicao, aviso de senha alterada). So estes podem sair pelo SendGrid.
   * Omitido = false. O e-mail simulado da campanha nunca e transacional.
   */
  transacional?: boolean;
}

type Transporte = 'memoria' | 'sendgrid' | 'brevo' | 'smtp' | 'console' | 'nenhum';

/** E-mails "enviados" pelo transporte em memoria (so em NODE_ENV=test). */
export const caixaDeSaida: Email[] = [];

// A marca de transacional fica fora do objeto do e-mail (que segue so com para/assunto/texto,
// conferido pelo teste de XSS): os testes perguntam com `foiTransacional(email)`.
const transacionaisNaCaixa = new WeakSet<Email>();

/** Se um e-mail da `caixaDeSaida` foi enviado como transacional (so em NODE_ENV=test). */
export function foiTransacional(email: Email): boolean {
  return transacionaisNaCaixa.has(email);
}

function transporte(transacional: boolean): Transporte {
  if (process.env.NODE_ENV === 'test') return 'memoria';
  if (transacional && process.env.SENDGRID_API_KEY) return 'sendgrid';
  if (process.env.BREVO_API_KEY) return 'brevo';
  if (process.env.SMTP_HOST) return 'smtp';
  return process.env.NODE_ENV === 'production' ? 'nenhum' : 'console';
}

const REMETENTE_PADRAO = 'Baluarte <nao-responda@baluarte.local>';

/** "Nome <email@dominio>" ou so "email@dominio" -> { name, email }. */
export function lerRemetente(valor: string): { name?: string; email: string } {
  const m = valor.match(/^\s*(.*?)\s*<\s*([^>\s]+)\s*>\s*$/);
  if (m) return m[1] ? { name: m[1].replace(/^"|"$/g, ''), email: m[2] } : { email: m[2] };
  return { email: valor.trim() };
}

let smtp: Transporter | null = null;
function clienteSmtp(): Transporter {
  if (!smtp) {
    const usuario = process.env.SMTP_USER;
    smtp = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 1025),
      // 465 = TLS implicito; nas demais portas o nodemailer negocia STARTTLS quando o servidor oferece.
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: usuario ? { user: usuario, pass: process.env.SMTP_PASS ?? '' } : undefined,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
    });
  }
  return smtp;
}

/** Envio pela API transacional do Brevo (o remetente precisa estar verificado na conta). */
async function enviarPeloBrevo(email: Email, remetente: string): Promise<void> {
  const resposta = await fetch(process.env.BREVO_API_URL ?? 'https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY!, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: lerRemetente(remetente),
      to: [{ email: email.para }],
      subject: email.assunto,
      textContent: email.texto,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!resposta.ok) {
    // So o status e o codigo do Brevo vao para o log (nunca a chave nem o corpo do e-mail).
    const detalhe = await resposta.json().catch(() => ({}));
    throw new Error(`Brevo respondeu ${resposta.status} ${(detalhe as { code?: string }).code ?? ''}`.trim());
  }
}

/**
 * Envio pela API HTTP v3 do SendGrid (POST /v3/mail/send, resposta 202). O remetente precisa
 * estar autenticado na conta (dominio com DKIM/SPF ou "single sender"). Tempo limite de 10 s.
 * Rastreamento de clique e abertura desligados: o SendGrid reescreveria os links de convite e
 * redefinicao por um dominio dele, e o token do link passaria por terceiros.
 */
async function enviarPeloSendGrid(email: Email, remetente: string): Promise<void> {
  const resposta = await fetch(process.env.SENDGRID_API_URL ?? 'https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: email.para }] }],
      from: lerRemetente(remetente),
      subject: email.assunto,
      content: [{ type: 'text/plain', value: email.texto }],
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!resposta.ok) {
    // So o status e a primeira mensagem de erro do SendGrid vao para o log (nunca a chave nem o
    // corpo do e-mail). A mensagem e cortada: ela vem de fora.
    const detalhe = (await resposta.json().catch(() => ({}))) as { errors?: { message?: unknown }[] };
    const msg = typeof detalhe.errors?.[0]?.message === 'string' ? detalhe.errors[0].message.slice(0, 120) : '';
    throw new Error(`SendGrid respondeu ${resposta.status} ${msg}`.trim());
  }
}

/**
 * Envia um e-mail. Devolve false (e registra no log) se nao foi possivel; nunca lanca,
 * para quem chama decidir se a falha muda a resposta.
 */
export async function enviarEmail(email: Email, opcoes: OpcoesEnvio = {}): Promise<boolean> {
  const transacional = opcoes.transacional === true;
  const modo = transporte(transacional);
  const remetente = process.env.EMAIL_REMETENTE ?? REMETENTE_PADRAO;
  try {
    if (modo === 'memoria') {
      const copia = { ...email };
      if (transacional) transacionaisNaCaixa.add(copia);
      caixaDeSaida.push(copia);
      return true;
    }
    if (modo === 'console') {
      console.log(`[e-mail] para ${email.para} — ${email.assunto}\n${email.texto}`);
      return true;
    }
    if (modo === 'nenhum') {
      const dica = transacional ? 'SENDGRID_API_KEY, BREVO_API_KEY ou SMTP_HOST' : 'BREVO_API_KEY ou SMTP_HOST; o SendGrid não leva e-mail de campanha';
      console.error(`[e-mail] nenhum transporte configurado (${dica}): "${email.assunto}" não foi enviado`);
      return false;
    }
    if (modo === 'sendgrid') {
      // Remetente proprio: o do SendGrid precisa ser de um dominio autenticado nele, e o do
      // SMTP do Gmail (que segue levando a campanha) precisa ser a propria conta do Gmail.
      await enviarPeloSendGrid(email, process.env.SENDGRID_REMETENTE || remetente);
      return true;
    }
    if (modo === 'brevo') {
      await enviarPeloBrevo(email, remetente);
      return true;
    }
    await clienteSmtp().sendMail({ from: remetente, to: email.para, subject: email.assunto, text: email.texto });
    return true;
  } catch (e) {
    console.error(`[e-mail] falha ao enviar "${email.assunto}"`, e instanceof Error ? e.message : e);
    return false;
  }
}

/** Endereco do frontend usado nos links dos e-mails. */
export function urlFrontend(): string {
  return (process.env.FRONTEND_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}
