import { falhar } from '../utils/resposta.js';
import { buscarPorId as buscarAtivo } from '../repositories/ativo.repository.js';
import { avancarVarreduras, progressoDaVarredura } from './cicloVarredura.service.js';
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

/**
 * Enfileira uma varredura (contrato N2 AT1: a resposta sempre traz EM_FILA, sem campo novo).
 * Simulada por padrao; REAL so com o modo ligado e o host na allowlist (W01), e quem a executa e
 * o worker, fora da API.
 */
export async function iniciar(atorId: string, ativoId: string, modo: ModoVarredura = 'SIMULADO') {
  const ativo = await buscarAtivo(ativoId);
  if (!ativo) falhar(404, 'Ativo não encontrado', 'ATIVO_NAO_ENCONTRADO');
  if (ativo.status !== 'Ativo') falhar(422, 'Varredura não permitida: ativo está inativo', 'ATIVO_INATIVO');
  if (modo === 'REAL') conferirModoReal(ativo.host);
  // RN-003: uma varredura por vez no mesmo ativo. Antes de checar, grava o status que o
  // tempo ja determinou (a anterior pode ter concluido sem ninguem ter lido).
  await avancarVarreduras();
  const scan = await repo.criarSeLivre(ativo.id, modo, ETAPA_REAL.fila);
  if (!scan) falhar(409, 'Já existe uma varredura em andamento para este ativo', 'VARREDURA_EM_ANDAMENTO');
  await registrarAuditoria(atorId, 'INICIAR_VARREDURA', `${scan.id} no ativo ${ativo.id} (${ativo.host})${modo === 'REAL' ? ' [modo REAL]' : ''}`);
  return { scanId: scan.id, ativoId: ativo.id, statusVarredura: 'EM_FILA', criadoEm: scan.criadoEm.toISOString() };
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
