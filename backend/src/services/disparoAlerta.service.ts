import { enviarEmail, urlFrontend, type Email } from '../config/email.js';
import {
  INTERVALO_MINIMO_AVALIACAO_MS,
  JANELA_AVALIACAO_DIAS,
  JANELA_ENVIO_ALERTA_MS,
  MAX_ITENS_POR_EMAIL,
  MAX_TENTATIVAS_ENVIO,
} from '../models/alerta.model.js';
import * as repo from '../repositories/alerta.repository.js';
import { janelaOfflineS } from './estacao.service.js';
import { msDoAmbiente } from '../utils/ambiente.js';

// Avaliacao dos alertas automaticos e envio por e-mail (W04, US-013).
//
// A API tambem roda serverless (plano B), entao a avaliacao nao depende de timer: ela e pedida
// NA ESCRITA E NA LEITURA, como a varredura simulada (B21), e o worker do processo de servidor
// (VM, `iniciarAvaliacaoAutomatica` no server.ts, como o disparo de campanhas do W05) e so mais
// um relogio. Quem pede:
//  - na escrita, o proprio evento: varredura simulada que concluiu com achados (a real, do W01,
//    conclui no processo src/worker.ts e e pega pela avaliacao seguinte da API), cruzamento da estacao
//    com achados novos, analise com AMEACA e o primeiro clique no link da campanha;
//  - na leitura, o que roda sozinho de tempos em tempos: o sino do frontend (GET
//    /alertas/disparos, consultado a cada minuto por quem esta logado), o painel de estacoes
//    e o logger do agente osquery. Essas leituras avaliam no maximo a cada 30 s por processo.
// A estacao offline nao tem evento de escrita (e justamente a falta dele): so uma leitura a
// percebe. LIMITE (so no serverless, onde nao ha worker): sem ninguem logado e sem nenhum agente
// falando com a API, nada e avaliado e o e-mail so sai na proxima requisicao que avalia. Na VM (processo de longa duracao) a
// avaliacao roda em segundo plano depois da resposta; numa funcao serverless ela pode congelar
// no meio, e nada se perde: o disparo e idempotente (ON CONFLICT) e o envio reivindicado e nao
// confirmado volta a sair depois da janela (tentativas contadas no banco).

/** Primeiro nome, para a saudacao (nunca o e-mail no corpo). */
function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] || 'tudo bem';
}

/** Uma linha so: quebra de linha e caractere de controle viram espaco (o nome do alerta e texto livre e vai no assunto). */
function umaLinha(texto: string): string {
  return texto.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

/** Resumo de um ou mais disparos de um usuario: titulo + link de cada um, nada alem disso. */
export function montarEmail(dest: { nome: string; email: string }, itens: repo.ItemReivindicado[]): Email {
  const base = urlFrontend();
  const assunto =
    itens.length === 1
      ? `[Baluarte] Alerta disparado: ${umaLinha(itens[0].nomeAlerta)}`
      : `[Baluarte] ${itens.length} alertas disparados`;
  const linhas = itens.map((i) => `- ${umaLinha(i.nomeAlerta)}: ${umaLinha(i.titulo)}\n  Detalhes: ${base}${i.link}`);
  const texto = [
    `Olá, ${primeiroNome(dest.nome)}.`,
    '',
    itens.length === 1
      ? 'Um alerta automático que você configurou no Baluarte foi disparado:'
      : 'Alertas automáticos que você configurou no Baluarte foram disparados:',
    '',
    ...linhas,
    '',
    `Seus alertas: ${base}/alerts`,
    '',
    'Para evitar excesso de mensagens, os alertas chegam agrupados: no máximo um e-mail a cada 15 minutos.',
    'Você recebe este e-mail porque criou essas regras. Para parar os e-mails, desligue "Alertas por e-mail" em Configurações (o aviso no sino da plataforma continua).',
  ].join('\n');
  return { para: dest.email, assunto, texto };
}

/** Manda os pendentes: um e-mail por usuario, no maximo um por janela. Nunca lanca por falha de envio. */
export async function despachar(agora: Date): Promise<{ enviados: number; falhas: number }> {
  await repo.dispensarInelegiveis();
  const limiteJanela = new Date(agora.getTime() - JANELA_ENVIO_ALERTA_MS);
  let enviados = 0;
  let falhas = 0;
  for (const usuario of await repo.usuariosComPendentes()) {
    const itens = await repo.reivindicar(usuario.id, agora, limiteJanela, MAX_ITENS_POR_EMAIL);
    if (!itens.length) continue; // e-mail recente: os pendentes esperam a janela
    const ids = itens.map((i) => i.id);
    if (await enviarEmail(montarEmail(usuario, itens))) {
      await repo.marcarEnviados(ids, agora);
      enviados += 1;
    } else {
      // enviarEmail ja registrou o motivo; aqui so o contexto (sem destinatario nem conteudo).
      console.error(`[alertas] e-mail de alerta não enviado (${ids.length} disparo(s)); nova tentativa depois da janela`);
      await repo.marcarFalha(ids, MAX_TENTATIVAS_ENVIO);
      falhas += 1;
    }
  }
  return { enviados, falhas };
}

/** Uma rodada completa: gera os disparos que as regras pedem e manda os e-mails. */
export async function avaliarAlertas(agora: Date = new Date()) {
  const janelaS = janelaOfflineS();
  const novos = await repo.gerarDisparos({
    agora,
    desde: new Date(agora.getTime() - JANELA_AVALIACAO_DIAS * 24 * 3600 * 1000),
    limiteOffline: new Date(agora.getTime() - janelaS * 1000),
    janelaOfflineS: janelaS,
  });
  return { novos, ...(await despachar(agora)) };
}

// ---- Execucao em segundo plano -------------------------------------------------------

let emCurso: Promise<void> | null = null;
let pedirDeNovo = false;
let ultimaAvaliacao = 0;

/**
 * Pede uma avaliacao sem esperar por ela; nunca lanca nem atrasa quem pediu. `evento` sempre
 * avalia (algo acabou de acontecer); `leitura` respeita INTERVALO_MINIMO_AVALIACAO_MS. Pedido
 * durante uma avaliacao em curso vira uma rodada logo depois dela (o evento nao se perde).
 */
export function solicitarAvaliacao(origem: 'evento' | 'leitura'): void {
  if (origem === 'leitura' && Date.now() - ultimaAvaliacao < INTERVALO_MINIMO_AVALIACAO_MS) return;
  if (emCurso) {
    pedirDeNovo = true;
    return;
  }
  ultimaAvaliacao = Date.now();
  emCurso = avaliarAlertas()
    .then(() => undefined)
    .catch((e) => console.error('[alertas] falha na avaliação dos alertas', e instanceof Error ? e.message : e))
    .finally(() => {
      emCurso = null;
      if (pedirDeNovo) {
        pedirDeNovo = false;
        solicitarAvaliacao('evento');
      }
    });
}

/** Espera a avaliacao em segundo plano em curso, inclusive a repetida (usado pelos testes). */
export async function aguardarAlertas(): Promise<void> {
  while (emCurso) await emCurso;
}

/** Zera o intervalo minimo das leituras (testes). */
export function liberarProximaLeitura(): void {
  ultimaAvaliacao = 0;
}

/** Worker ligado? ALERTAS_AVALIACAO_AUTOMATICA=0/false desliga (padrao: ligado). */
export function avaliacaoAutomaticaLigada(): boolean {
  const v = process.env.ALERTAS_AVALIACAO_AUTOMATICA?.trim().toLowerCase();
  return v !== '0' && v !== 'false';
}

/**
 * Worker da avaliacao no processo de servidor (server.ts; a funcao serverless importa o app, nao
 * este arquivo). A cada ALERTAS_AVALIACAO_INTERVALO_MS (padrao 60 s) pede uma avaliacao; ao subir,
 * ja avalia o que aconteceu com o servidor fora do ar. Devolve quem desliga.
 */
export function iniciarAvaliacaoAutomatica(): () => void {
  if (!avaliacaoAutomaticaLigada()) {
    console.log('[alertas] avaliacao automatica desligada (ALERTAS_AVALIACAO_AUTOMATICA=0)');
    return () => {};
  }
  const intervalo = msDoAmbiente('ALERTAS_AVALIACAO_INTERVALO_MS', 60_000);
  const timer = setInterval(() => solicitarAvaliacao('evento'), intervalo);
  timer.unref();
  solicitarAvaliacao('evento');
  console.log(`[alertas] avaliacao automatica dos alertas a cada ${intervalo} ms`);
  return () => clearInterval(timer);
}
