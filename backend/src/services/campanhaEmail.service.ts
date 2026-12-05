import { enviarEmail, urlFrontend, type Email } from '../config/email.js';
import type { DestinatarioCampanha } from '../models/campanha.model.js';
import { marcarEnviados } from '../repositories/campanha.repository.js';
import { ISCAS, TEMPLATE_PADRAO_ISCA, type Isca } from './iscas.data.js';

// E-mail da campanha de phishing SIMULADO (treinamento interno). Regras:
//  - sai pelo mesmo canal dos e-mails de conta (config/email.ts): remetente da plataforma
//    (EMAIL_REMETENTE), Mailpit em dev/demo, caixa em memoria nos testes, nada em
//    producao sem SMTP;
//  - so texto: sem anexo, sem HTML (logo, sem pixel de abertura), sem formulario e sem
//    pedido de senha;
//  - os dois links apontam para o proprio frontend da plataforma (nenhum link externo): o CTA da
//    isca leva a /t/<token>/acesso (a pagina de login falsa, #7) e o rodape a /t/<token>/reportar
//    (reporte). O token e o mesmo; no banco fica so o hash (CampaignEvent.tokenHash);
//  - o rodape identifica a mensagem como simulacao da plataforma Baluarte e deixa claro que nada
//    do que a pessoa digitar na pagina e coletado ou guardado (a pagina falsa #7 registra so o
//    evento da submissao, nunca a senha).

export type { DestinatarioCampanha };

// Sorteio da isca por destinatario. Deterministico: o mesmo destinatario recebe sempre a mesma
// isca do template, mesmo que a campanha reenvie (idempotencia, como o clique). A chave e o token
// do destinatario (um por CampaignEvent, reusado no reenvio; so o hash fica no banco). Hash djb2
// estavel, so para espalhar por igual entre as iscas do array; nao e seguranca.
function indiceEstavel(chave: string, tamanho: number): number {
  let h = 5381;
  for (let i = 0; i < chave.length; i++) h = ((h << 5) + h + chave.charCodeAt(i)) >>> 0;
  return h % tamanho;
}

/** Isca sorteada de um template para um destinatario (determinístico pelo token). */
export function selecionarIsca(template: string, token: string): Isca {
  const iscas = ISCAS[template] ?? ISCAS[TEMPLATE_PADRAO_ISCA];
  return iscas[indiceEstavel(token, iscas.length)];
}

/**
 * Links do e-mail para um token, todos no proprio frontend: `treinamento` (/t/<token>, o
 * treinamento pos-clique), `acesso` (/t/<token>/acesso, a pagina de login falsa do #7, para onde
 * a isca leva) e `reportar` (/t/<token>/reportar, o reporte do rodape).
 */
export function linksCampanha(token: string): { treinamento: string; acesso: string; reportar: string } {
  const base = `${urlFrontend()}/t/${token}`;
  return { treinamento: base, acesso: `${base}/acesso`, reportar: `${base}/reportar` };
}

/** Monta o e-mail simulado de um destinatario, pelo template da campanha. */
export function mensagemCampanha(template: string, destinatario: DestinatarioCampanha): Email {
  const isca = selecionarIsca(template, destinatario.token);
  const { acesso, reportar } = linksCampanha(destinatario.token);
  // O CTA da isca leva a pessoa a pagina de login falsa (#7): e la que o percurso ganha valor
  // (cair na pagina, submeter, cair na ficha do treinamento). A pagina nunca guarda a senha.
  const texto =
    isca.corpo(destinatario.nome, acesso) +
    '\n\n---\n' +
    'SIMULAÇÃO DE PHISHING — treinamento interno de conscientização da plataforma Baluarte, ' +
    'enviado pela equipe de segurança da sua empresa. Nada do que você digitar na página é ' +
    'coletado ou guardado.\n' +
    `Achou este e-mail suspeito? Reporte aqui: ${reportar}`;
  return { para: destinatario.email, assunto: isca.assunto, texto };
}

/**
 * Envia o e-mail da campanha a cada destinatario e marca `enviadoEm` so de quem recebeu.
 * Falha de envio nao desfaz a campanha (o evento continua sem `enviadoEm`). Devolve
 * quantos e-mails sairam.
 */
export async function enviarEmailsCampanha(
  campanha: { id: string; template: string },
  destinatarios: (DestinatarioCampanha & { userId: string })[],
): Promise<number> {
  const enviados: string[] = [];
  // Em sequencia: o volume de uma campanha interna e pequeno e o SMTP de dev (Mailpit)
  // nao precisa de pool; um destinatario que falha nao impede os outros.
  for (const d of destinatarios) {
    // Nunca transacional: a politica do SendGrid proibe phishing simulado (W08), entao este
    // e-mail sai pelo Brevo/SMTP mesmo com SENDGRID_API_KEY definida.
    if (await enviarEmail(mensagemCampanha(campanha.template, d), { transacional: false })) enviados.push(d.userId);
  }
  if (enviados.length > 0) {
    await marcarEnviados(campanha.id, enviados);
  }
  return enviados.length;
}
