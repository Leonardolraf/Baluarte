import { falhar } from '../utils/resposta.js';
import { buscarPorId as buscarAtivo } from '../repositories/ativo.repository.js';
import { STATUS_VARREDURA_ENCERRADA } from '../models/dominio.model.js';
import { avancarVarreduras, DURACAO_VARREDURA_MS, progressoDaVarredura } from './cicloVarredura.service.js';
import { registrarAuditoria } from './auditoria.service.js';
import * as repo from '../repositories/varredura.repository.js';
import { alvosAutorizados, ferramentasLigadas, modoRealLigado } from '../config/scannerReal.js';
import { alvoDoHost, ConfiguracaoVarreduraInvalida, ETAPA_REAL, type ModoVarredura } from '../models/varreduraReal.model.js';

/**
 * Pode haver varredura real deste host? Desligado por omissao (W01): sem VARREDURA_REAL=1 e o
 * host exato na allowlist, nao. Nunca varre terceiros: a URL varrida e a da allowlist.
 */
function conferirModoReal(host: string): void {
  if (!modoRealLigado()) falhar(422, 'Varredura real desligada neste servidor (use a simulada)', 'VARREDURA_REAL_DESLIGADA');
  let alvos;
  try {
    alvos = alvosAutorizados();
  } catch (e) {
    if (!(e instanceof ConfiguracaoVarreduraInvalida)) throw e;
    console.error('[varredura-real]', e.message);
    return falhar(503, 'Varredura real mal configurada no servidor', 'VARREDURA_REAL_MAL_CONFIGURADA');
  }
  if (!alvoDoHost(alvos, host))
    falhar(403, 'Alvo não autorizado para varredura real: o host não está na lista de alvos permitidos', 'ALVO_NAO_AUTORIZADO');
}

/** GET /scans/configuracao: o que a tela precisa para oferecer a varredura real. */
export function configuracao() {
  try {
    const alvos = modoRealLigado() ? alvosAutorizados() : [];
    return { modoReal: alvos.length > 0, ferramentas: alvos.length ? ferramentasLigadas() : [], hostsAutorizados: alvos.map((a) => a.host) };
  } catch (e) {
    if (!(e instanceof ConfiguracaoVarreduraInvalida)) throw e;
    return { modoReal: false, ferramentas: [], hostsAutorizados: [] };
  }
}

const MENSAGEM_EM_ANDAMENTO = 'Já existe uma varredura em andamento para este ativo';

/**
 * Cria a varredura no ativo com as regras do contrato (ativo existe, esta ativo e livre: RN-003)
 * e, na REAL, as do W01 (modo ligado, host na allowlist). Usado por iniciar (POST /scans) e
 * repetir (W09), para as duas seguirem exatamente a mesma regra.
 */
async function enfileirar(ativoId: string, modo: ModoVarredura) {
  const ativo = await buscarAtivo(ativoId);
  if (!ativo) falhar(404, 'Ativo não encontrado', 'ATIVO_NAO_ENCONTRADO');
  if (ativo.status !== 'Ativo') falhar(422, 'Varredura não permitida: ativo está inativo', 'ATIVO_INATIVO');
  if (modo === 'REAL') conferirModoReal(ativo.host);
  // RN-003: uma varredura por vez no mesmo ativo. Antes de checar, grava o status que o
  // tempo ja determinou (a anterior pode ter concluido sem ninguem ter lido).
  await avancarVarreduras();
  const scan = await repo.criarSeLivre(ativo.id, modo, ETAPA_REAL.fila);
  if (!scan) falhar(409, MENSAGEM_EM_ANDAMENTO, 'VARREDURA_EM_ANDAMENTO');
  return { ativo, scan };
}

const sufixoModo = (modo: string) => (modo === 'REAL' ? ' [modo REAL]' : '');

/**
 * Enfileira uma varredura (contrato N2 AT1: a resposta sempre traz EM_FILA, sem campo novo).
 * Simulada por padrao; REAL so com o modo ligado e o host na allowlist (W01), e quem a executa e
 * o worker, fora da API.
 */
export async function iniciar(atorId: string, ativoId: string, modo: ModoVarredura = 'SIMULADO') {
  const { ativo, scan } = await enfileirar(ativoId, modo);
  await registrarAuditoria(atorId, 'INICIAR_VARREDURA', `${scan.id} no ativo ${ativo.id} (${ativo.host})${sufixoModo(modo)}`);
  return { scanId: scan.id, ativoId: ativo.id, statusVarredura: 'EM_FILA', criadoEm: scan.criadoEm.toISOString() };
}

/**
 * Cancela a varredura em fila ou em andamento (W09), simulada ou real. Nenhum achado nasce (eles
 * so nascem na conclusao) e o ativo fica livre para outra varredura. A corrida com a conclusao (na
 * leitura ou pelo worker) e resolvida no repository (trava + relogio depois da trava): quem perde
 * recebe 409.
 */
export async function cancelar(atorId: string, id: string) {
  const r = await repo.cancelar(id, DURACAO_VARREDURA_MS);
  if (r.resultado === 'NAO_ENCONTRADA') falhar(404, 'Varredura não encontrada', 'VARREDURA_NAO_ENCONTRADA');
  if (r.resultado === 'JA_CANCELADA') falhar(409, 'A varredura já foi cancelada', 'VARREDURA_JA_CANCELADA');
  if (r.resultado === 'JA_FALHOU') falhar(409, 'A varredura já terminou com falha e não pode mais ser cancelada', 'VARREDURA_JA_FALHOU');
  if (r.resultado === 'VENCIDA') {
    // O tempo ja concluiu a simulada: grava a conclusao (com os achados) antes de recusar, para a
    // proxima leitura mostrar o que a resposta diz.
    await avancarVarreduras();
  }
  if (r.resultado === 'JA_CONCLUIDA' || r.resultado === 'VENCIDA')
    falhar(409, 'A varredura já foi concluída e não pode mais ser cancelada', 'VARREDURA_JA_CONCLUIDA');
  const scan = await repo.buscar(id);
  if (!scan) falhar(404, 'Varredura não encontrada', 'VARREDURA_NAO_ENCONTRADA');
  await registrarAuditoria(
    atorId,
    'CANCELAR_VARREDURA',
    `${scan.id} no ativo ${scan.assetId} (${scan.asset.host}); estava ${r.statusAnterior}${sufixoModo(scan.modo)}`,
  );
  return comProgresso(scan, r.canceladoEm);
}

/**
 * Repete uma varredura encerrada (concluida, falha ou cancelada; W09): cria uma nova no mesmo ativo
 * e no mesmo modo, com as mesmas regras do POST /scans (ativo ativo, RN-003 e, na real, a allowlist).
 * A resposta e a do contrato mais a origem.
 */
export async function repetir(atorId: string, id: string) {
  await avancarVarreduras();
  const origem = await repo.buscar(id);
  if (!origem) falhar(404, 'Varredura não encontrada', 'VARREDURA_NAO_ENCONTRADA');
  // A propria varredura ainda em curso ocupa o ativo: e o mesmo caso do RN-003.
  if (!(STATUS_VARREDURA_ENCERRADA as readonly string[]).includes(origem.status))
    falhar(409, MENSAGEM_EM_ANDAMENTO, 'VARREDURA_EM_ANDAMENTO');
  const modo = origem.modo as ModoVarredura;
  const { ativo, scan } = await enfileirar(origem.assetId, modo);
  await registrarAuditoria(
    atorId,
    'REPETIR_VARREDURA',
    `${scan.id} no ativo ${ativo.id} (${ativo.host}); repete ${origem.id}${sufixoModo(modo)}`,
  );
  return {
    scanId: scan.id,
    ativoId: ativo.id,
    statusVarredura: 'EM_FILA',
    criadoEm: scan.criadoEm.toISOString(),
    repeteVarreduraId: origem.id,
  };
}

type VarreduraLida = NonNullable<Awaited<ReturnType<typeof repo.buscar>>>;

/** Varredura como a API devolve: o registro do banco mais progresso, etapa e estimativa (B26). */
function comProgresso(scan: VarreduraLida, agora: Date) {
  // W01: a simulada sai com os mesmos campos de antes (as colunas do modo real ficam de fora).
  if (scan.modo === 'REAL') return { ...scan, ...progressoDaVarredura(scan, agora) };
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { modo, progresso, etapa, erro, iniciadoEm, atualizadoEm, ...simulada } = scan;
  return { ...simulada, ...progressoDaVarredura(scan, agora) };
}

/**
 * Lista tecnica das varreduras; o status (e os achados) avancam aqui, na leitura. O mesmo
 * `agora` avanca e calcula o progresso, entao status e progresso nao se contradizem.
 */
export async function listar() {
  const agora = new Date();
  await avancarVarreduras(agora);
  return (await repo.listar()).map((scan) => comProgresso(scan, agora));
}

/** Uma varredura (B26): avanca as pendentes, como a lista, e devolve so esta. */
export async function detalhe(id: string) {
  const agora = new Date();
  await avancarVarreduras(agora);
  const scan = await repo.buscar(id);
  if (!scan) falhar(404, 'Varredura não encontrada', 'VARREDURA_NAO_ENCONTRADA');
  return comProgresso(scan, agora);
}
