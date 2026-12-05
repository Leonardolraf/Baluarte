import {
  DISPAROS_NO_SINO,
  MAX_REGRAS_POR_USUARIO,
  MSG_LIMIAR,
  limiarDoTipo,
  type DisparoAlertaDto,
  type RegraAlertaDto,
  type TipoEventoAlerta,
} from '../models/alerta.model.js';
import * as repo from '../repositories/alerta.repository.js';
import { falhar } from '../utils/resposta.js';
import { registrarAuditoria } from './auditoria.service.js';
import { solicitarAvaliacao } from './disparoAlerta.service.js';

// Regras de alerta do usuario logado (W04, US-013) e o sino de alertas. Cada operador ve e
// mexe so nas proprias regras; a avaliacao e o envio ficam em disparoAlerta.service.ts.

function paraDto(r: repo.RegraComContagem): RegraAlertaDto {
  return {
    id: r.id,
    nome: r.nome,
    tipoEvento: r.tipoEvento as TipoEventoAlerta,
    limiar: r.limiar,
    canal: r.canal,
    ativo: r.ativo,
    criadoEm: r.criadoEm,
    disparos: r._count.disparos,
    ultimoDisparoEm: r.disparos[0]?.criadoEm ?? null,
  };
}

function descrever(r: { nome: string; tipoEvento: string; limiar: number | null }): string {
  return `${r.nome} (${r.tipoEvento}${r.limiar !== null ? ` >= ${r.limiar}` : ''})`;
}

export async function listar(usuarioId: string): Promise<RegraAlertaDto[]> {
  return (await repo.listarRegras(usuarioId)).map(paraDto);
}

export async function criar(
  usuarioId: string,
  entrada: { nome: string; tipoEvento: TipoEventoAlerta; limiar: unknown },
): Promise<RegraAlertaDto> {
  const limiar = limiarDoTipo(entrada.tipoEvento, entrada.limiar);
  if (limiar === undefined) falhar(400, MSG_LIMIAR, 'LIMIAR_INVALIDO');
  const dados = { nome: entrada.nome, tipoEvento: entrada.tipoEvento, limiar };
  const id = await repo.criarRegra(usuarioId, dados, new Date(), MAX_REGRAS_POR_USUARIO);
  if (!id) falhar(409, `Limite de ${MAX_REGRAS_POR_USUARIO} alertas por usuário atingido: exclua um alerta antes de criar outro`, 'LIMITE_ALERTAS');
  await registrarAuditoria(usuarioId, 'CRIAR_ALERTA', descrever(dados));
  return paraDto((await repo.buscarRegra(id, usuarioId))!);
}

async function daPessoa(id: string, usuarioId: string) {
  const regra = await repo.buscarRegra(id, usuarioId);
  if (!regra) falhar(404, 'Alerta não encontrado', 'ALERTA_NAO_ENCONTRADO');
  return regra;
}

export async function alterarAtivo(usuarioId: string, id: string, ativo: boolean): Promise<RegraAlertaDto> {
  const regra = await daPessoa(id, usuarioId);
  if (regra.ativo !== ativo) {
    await repo.alterarAtivo(id, ativo);
    await registrarAuditoria(usuarioId, ativo ? 'ATIVAR_ALERTA' : 'PAUSAR_ALERTA', descrever(regra));
  }
  return paraDto((await repo.buscarRegra(id, usuarioId))!);
}

export async function excluir(usuarioId: string, id: string): Promise<void> {
  const regra = await daPessoa(id, usuarioId);
  await repo.excluirRegra(id);
  await registrarAuditoria(usuarioId, 'EXCLUIR_ALERTA', descrever(regra));
}

/**
 * Sino: os disparos mais recentes das regras do usuario e quantos ainda nao foram lidos. A
 * leitura tambem pede uma avaliacao (com intervalo minimo): o sino e o relogio da estacao
 * offline (ver disparoAlerta.service.ts).
 */
export async function sino(usuarioId: string): Promise<{ dados: DisparoAlertaDto[]; naoLidos: number }> {
  solicitarAvaliacao('leitura');
  const [disparos, naoLidos] = await Promise.all([repo.listarDisparos(usuarioId, DISPAROS_NO_SINO), repo.contarNaoLidos(usuarioId)]);
  return {
    naoLidos,
    dados: disparos.map((d) => ({
      id: d.id,
      regraId: d.regraId,
      nomeAlerta: d.regra.nome,
      tipoEvento: d.regra.tipoEvento as TipoEventoAlerta,
      titulo: d.titulo,
      link: d.link,
      criadoEm: d.criadoEm,
      lido: d.lidoEm !== null,
      envio: d.envio as DisparoAlertaDto['envio'],
    })),
  };
}

/** Marca todos como lidos; so audita quando havia o que marcar (abrir o sino vazio nao grava). */
export async function marcarLidos(usuarioId: string): Promise<number> {
  const marcados = await repo.marcarLidos(usuarioId, new Date());
  if (marcados) await registrarAuditoria(usuarioId, 'LER_ALERTAS', `${marcados} disparo(s) marcado(s) como lido(s)`);
  return marcados;
}
