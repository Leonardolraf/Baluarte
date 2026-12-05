import { elegivelParaCampanha, exigeConfirmacao, atrasoDoDisparo, type MotivoCancelamento } from '../models/campanha.model.js';
import * as repo from '../repositories/campanha.repository.js';
import { gerarTokenLink, hashToken } from '../utils/tokens.js';
import { msDoAmbiente } from '../utils/ambiente.js';
import { registrarAuditoria } from './auditoria.service.js';
import { enviarEmailsCampanha } from './campanhaEmail.service.js';

// Disparo automatico de campanhas agendadas (W05).
//
// Quem dispara:
//  - um worker simples no processo da API (`iniciarDisparoAutomatico`, chamado so pelo
//    server.ts), que roda a cada CAMPANHA_DISPARO_INTERVALO_MS (padrao 30 s) e e desligado com
//    CAMPANHA_DISPARO_AUTOMATICO=0. E o caminho da VM;
//  - a leitura, como no ciclo da varredura (`avancarVarreduras`): GET /campanhas,
//    GET /campanhas/:id e GET /dashboard chamam `dispararNaLeitura`. E o caminho do plano B
//    serverless, onde nao ha processo vivo entre requisicoes: la a campanha so sai quando
//    alguem abre essas telas, com o atraso que isso der (registrado).
//
// Os dois caminhos usam a mesma reivindicacao no banco (`repo.reivindicarVencidas`, com
// FOR UPDATE SKIP LOCKED): dois disparadores ao mesmo tempo, no mesmo processo ou em
// processos diferentes, nunca enviam a mesma campanha duas vezes.
//
// Garantia: NO MAXIMO uma vez. A reivindicacao e gravada antes do envio; se o processo morrer
// entre os dois, a campanha fica disparada sem e-mail (eventos sem `enviadoEm`, o que a tela
// mostra) e nao e reenviada sozinha. Um e-mail de phishing simulado repetido e pior que um que
// nao saiu, e a auditoria registra o disparo para alguem conferir.

/** Quantas campanhas uma rodada reivindica (as demais ficam para a proxima). */
export const LOTE_DISPARO = 10;

/** Intervalo padrao do worker. */
export const INTERVALO_DISPARO_PADRAO_MS = 30_000;

/** Intervalo do worker: CAMPANHA_DISPARO_INTERVALO_MS (vazio, zero ou invalido = 30 s). */
export function intervaloDisparoMs(): number {
  return msDoAmbiente('CAMPANHA_DISPARO_INTERVALO_MS', INTERVALO_DISPARO_PADRAO_MS);
}

/** Worker ligado por padrao; CAMPANHA_DISPARO_AUTOMATICO=0 (ou false/nao) desliga. */
export function disparoAutomaticoLigado(): boolean {
  const v = (process.env.CAMPANHA_DISPARO_AUTOMATICO ?? '').trim().toLowerCase();
  return !['0', 'false', 'nao', 'não', 'off'].includes(v);
}

export type ResultadoDisparo = {
  idCampanha: string;
  resultado: 'ENVIADA' | 'CANCELADA' | 'FALHA';
  motivo?: MotivoCancelamento;
  destinatarios: number;
  emailsEnviados: number;
  removidos: number;
  atrasoSegundos: number;
};

const iso = (d: Date) => d.toISOString();

/** Processa UMA campanha ja reivindicada por este disparador. */
async function processar(c: repo.CampanhaReivindicada): Promise<ResultadoDisparo> {
  const atrasoSegundos = atrasoDoDisparo(c.agendadaPara, c.disparadaEm) ?? 0;
  const base = { idCampanha: c.id, destinatarios: 0, emailsEnviados: 0, removidos: 0, atrasoSegundos };
  const quando = `agendada para ${iso(c.agendadaPara)}, disparada em ${iso(c.disparadaEm)}, atraso de ${atrasoSegundos} s`;

  // Elegibilidade no MOMENTO do disparo: a conta pode ter sido inativada ou mudado de e-mail
  // desde o agendamento. A regra e a mesma da criacao (elegivelParaCampanha).
  const eventos = await repo.eventosParaDisparo(c.id);
  const elegiveis = eventos.filter((e) => elegivelParaCampanha(e.user));
  const removidos = eventos.filter((e) => !elegivelParaCampanha(e.user));

  let motivo: MotivoCancelamento | null = null;
  if (elegiveis.length === 0) motivo = 'SEM_DESTINATARIOS_ELEGIVEIS';
  else if (!c.envioConfirmado) {
    // Trava de envio em massa: na hora nao ha ninguem para confirmar, entao vale so a
    // confirmacao registrada no agendamento. Sem ela, se a regra passou a exigir (mais gente
    // elegivel do que no agendamento), a campanha e cancelada em vez de enviada.
    const totalElegiveis = (await repo.candidatosDestinatario(null)).filter(elegivelParaCampanha).length;
    if (exigeConfirmacao(elegiveis.length, totalElegiveis)) motivo = 'CONFIRMACAO_ENVIO_EM_MASSA';
  }
  if (motivo) {
    await repo.cancelarNoDisparo(c.id, motivo);
    await registrarAuditoria(null, 'CANCELAR_CAMPANHA_AGENDADA', `${c.id} (${c.nome}): cancelada no disparo, motivo ${motivo}; ${quando}`);
    return { ...base, resultado: 'CANCELADA', motivo, destinatarios: elegiveis.length };
  }

  // O token do link nasce agora (no banco fica so o hash; o claro vai so no e-mail).
  const destinos = elegiveis.map((e) => ({ ...e, token: gerarTokenLink() }));
  await repo.prepararEnvio(
    c.id,
    removidos.map((e) => e.id),
    destinos.map((d) => ({ id: d.id, tokenHash: hashToken(d.token), destinatario: d.user.email })),
  );
  const emailsEnviados = await enviarEmailsCampanha(
    c,
    destinos.map((d) => ({ userId: d.userId, nome: d.user.nome, email: d.user.email, token: d.token })),
  );
  const fora = removidos.length ? `; ${removidos.length} destinatário(s) fora da elegibilidade removido(s)` : '';
  await registrarAuditoria(
    null,
    'DISPARAR_CAMPANHA_AGENDADA',
    `${c.id} (${c.nome}): ${emailsEnviados} de ${destinos.length} e-mail(s) enviado(s); ${quando}${fora}`,
  );
  return { ...base, resultado: 'ENVIADA', destinatarios: destinos.length, emailsEnviados, removidos: removidos.length };
}

/**
 * Uma rodada do disparo: reivindica as campanhas vencidas (ate LOTE_DISPARO) e envia cada uma.
 * `agora` injeta o relogio (testes); sem ele vale o relogio do banco, lido depois da trava.
 * A falha de uma campanha nao impede as outras: vai para o log e para a auditoria.
 */
export async function dispararAgendadas(agora: Date | null = null): Promise<ResultadoDisparo[]> {
  const reivindicadas = await repo.reivindicarVencidas(agora, LOTE_DISPARO);
  const resultados: ResultadoDisparo[] = [];
  for (const c of reivindicadas) {
    try {
      resultados.push(await processar(c));
    } catch (e) {
      console.error('[disparo] falha ao disparar a campanha agendada', c.id, e);
      await registrarAuditoria(null, 'FALHA_DISPARO_CAMPANHA', `${c.id} (${c.nome}): disparo interrompido, nenhum reenvio automático`);
      resultados.push({
        idCampanha: c.id, resultado: 'FALHA', destinatarios: 0, emailsEnviados: 0, removidos: 0,
        atrasoSegundos: atrasoDoDisparo(c.agendadaPara, c.disparadaEm) ?? 0,
      });
    }
  }
  return resultados;
}

/**
 * Fallback na leitura (plano B serverless): roda uma rodada sem nunca derrubar a requisicao.
 * Com o worker ligado, quase sempre nao ha nada vencido e a consulta sai vazia.
 */
export async function dispararNaLeitura(): Promise<void> {
  try {
    await dispararAgendadas();
  } catch (e) {
    console.error('[disparo] falha na avaliacao das campanhas agendadas', e);
  }
}

/**
 * Liga o worker no processo (so o server.ts chama). Uma rodada por vez: se a anterior ainda
 * esta enviando, o tique e pulado. Devolve a funcao que para o worker.
 */
export function iniciarDisparoAutomatico(): () => void {
  if (!disparoAutomaticoLigado()) {
    console.log('[disparo] disparo automatico de campanhas desligado (CAMPANHA_DISPARO_AUTOMATICO=0)');
    return () => {};
  }
  let rodando = false;
  const tique = async () => {
    if (rodando) return;
    rodando = true;
    try {
      await dispararNaLeitura();
    } finally {
      rodando = false;
    }
  };
  const intervalo = intervaloDisparoMs();
  const timer = setInterval(() => void tique(), intervalo);
  timer.unref();
  // Ao subir, ja dispara o que venceu com o servidor fora do ar.
  void tique();
  console.log(`[disparo] disparo automatico de campanhas a cada ${intervalo} ms`);
  return () => clearInterval(timer);
}
