import { timingSafeEqual } from 'node:crypto';
import { falhar } from '../utils/resposta.js';
import { gerarTokenLink, hashToken } from '../utils/tokens.js';
import {
  consultasMalware,
  deteccaoDaConsulta,
  detalhesInscricao,
  eventoResultado,
  hashesValidos,
  linhaDeteccao,
  MAX_DETECCOES_POR_COLETA,
  MAX_HASHES_CONHECIDOS,
  pastasDeRisco,
  ARQUIVO_REGRAS_YARA,
  REGRA_HASH_CONHECIDO,
  REGRA_SENTINELA_YARA,
  type DeteccaoMalware,
  type ItemDeteccao,
  intervaloDaCategoriaNoBase,
  INTERVALO_DEV_S,
  INTERVALO_MAX_S,
  INTERVALO_MIN_S,
  INTERVALO_PRODUCAO_S,
  linhaPorta,
  linhaPrograma,
  linhaSistema,
  PROTOCOLOS,
  QUERIES,
  SPLAY_PERCENTUAL,
  type CategoriaQuery,
  type Estacao,
  type ItemPorta,
  type ItemPrograma,
  type SistemaOperacional,
} from '../models/agente.model.js';
import { registrarAuditoria } from './auditoria.service.js';
import { verificarEmSegundoPlano } from './cruzamento.service.js';
import { solicitarAvaliacao } from './disparoAlerta.service.js';
import * as repo from '../repositories/agente.repository.js';
import { codigoHash, ehCodigoVinculo } from '../models/vinculoEstacao.model.js';
import * as vinculoRepo from '../repositories/vinculoEstacao.repository.js';

// Lado servidor do protocolo remoto TLS do osquery (B07). O osquery se inscreve com o
// segredo compartilhado (OSQUERY_ENROLL_SECRET), recebe a chave da estacao (node_key) e
// passa a usa-la para buscar a configuracao e enviar os resultados das queries.

/** Segredo menor que isso nao liga a inscricao (seria adivinhavel). */
export const TAMANHO_MINIMO_SEGREDO = 16;

/** Segredo configurado no ambiente, ou null (inscricao desligada). */
export function segredoConfigurado(): string | null {
  const s = process.env.OSQUERY_ENROLL_SECRET?.trim();
  return s && s.length >= TAMANHO_MINIMO_SEGREDO ? s : null;
}

/**
 * Compara o segredo em tempo constante: os dois lados viram SHA-256 (mesmo tamanho, o que
 * o timingSafeEqual exige), entao nem o tamanho do segredo vaza pelo tempo de resposta.
 */
export function segredoConfere(recebido: string, esperado: string): boolean {
  const a = Buffer.from(hashToken(recebido), 'hex');
  const b = Buffer.from(hashToken(esperado), 'hex');
  return timingSafeEqual(a, b);
}

/**
 * Intervalo-base das queries em segundos (o dos programas): OSQUERY_INTERVALO_S, ou 1 h em
 * producao e 5 min fora. E tambem a base da janela de online/offline do painel (B13).
 */
export function intervaloQueries(): number {
  const bruto = Number(process.env.OSQUERY_INTERVALO_S);
  if (Number.isInteger(bruto) && bruto >= INTERVALO_MIN_S && bruto <= INTERVALO_MAX_S) return bruto;
  return process.env.NODE_ENV === 'production' ? INTERVALO_PRODUCAO_S : INTERVALO_DEV_S;
}

/** Intervalo de uma categoria (B08): base x FATOR_INTERVALO, entre o minimo e o maximo. */
export function intervaloDaCategoria(categoria: CategoriaQuery, base: number = intervaloQueries()): number {
  return intervaloDaCategoriaNoBase(categoria, base);
}

// ---- Malware nas pastas de risco (W02) -----------------------------------------------

const avisados = new Set<string>();
function avisarUmaVez(chave: string, mensagem: string) {
  if (avisados.has(chave)) return;
  avisados.add(chave);
  console.warn(mensagem);
}

/**
 * SHA-256 conhecidos como maliciosos para a procura por hash: os de AGENTE_MALWARE_HASHES (lista
 * separada por virgula) e os que o ClamAV do Baluarte deu como AMEACA (B17), os mais recentes
 * primeiro, ate MAX_HASHES_CONHECIDOS.
 */
export async function hashesConhecidos(): Promise<string[]> {
  const doAmbiente = hashesValidos((process.env.AGENTE_MALWARE_HASHES ?? '').split(','));
  const doBanco = await repo.hashesDeAmeacas(MAX_HASHES_CONHECIDOS);
  return hashesValidos([...doAmbiente, ...doBanco]).slice(0, MAX_HASHES_CONHECIDOS);
}

/** Pastas de risco configuradas (AGENTE_MALWARE_PASTAS); nome fora do catalogo vai para o log. */
function pastasConfiguradas() {
  const { pastas, desconhecidas } = pastasDeRisco(process.env.AGENTE_MALWARE_PASTAS);
  if (desconhecidas.length)
    avisarUmaVez(`pastas:${desconhecidas.join(',')}`, `[agente] AGENTE_MALWARE_PASTAS: ignoradas as pastas fora do catálogo: ${desconhecidas.join(', ')}`);
  return pastas;
}

/** Todas as consultas agendadas: o inventario (QUERIES) e as de malware da configuracao atual. */
export async function consultasAgendadas() {
  const pastas = pastasConfiguradas();
  const malware = pastas.length ? consultasMalware({ pastas, hashes: await hashesConhecidos() }) : {};
  return { ...QUERIES, ...malware };
}

/** Configuracao do osquery (mesmo formato do arquivo osquery.conf). */
export async function configuracao() {
  const base = intervaloQueries();
  const consultas = await consultasAgendadas();
  const schedule = Object.fromEntries(
    Object.entries(consultas).map(([nome, q]) => [
      nome,
      {
        query: q.query,
        interval: intervaloDaCategoria(q.categoria, base),
        snapshot: true,
        ...(q.platform ? { platform: q.platform } : {}),
      },
    ]),
  );
  // splay: espalha as execucoes para as estacoes nao consultarem todas no mesmo instante.
  return { options: { schedule_splay_percent: SPLAY_PERCENTUAL }, schedule };
}

function sistemaDe(linha: { name?: string | null; version?: string | null; build?: string | null; platform?: string | null } | undefined, reserva: string): SistemaOperacional {
  const soNome = linha?.name ?? null;
  const soVersao = linha?.version ?? null;
  const rotulo = [soNome, soVersao && !soNome?.includes(soVersao) ? soVersao : null].filter(Boolean).join(' ');
  return {
    sistema: (rotulo || reserva).slice(0, 255),
    soNome,
    soVersao,
    soBuild: linha?.build ?? null,
    soPlataforma: linha?.platform ?? null,
  };
}

/** Host do ativo da estacao: o hostname, sem colidir com um ativo ja cadastrado. */
async function hostLivre(base: string, hostIdentifier: string): Promise<string> {
  const limpo = base.trim().toLowerCase().slice(0, 200) || 'estacao';
  const candidatos = [limpo, `${limpo}-${hashToken(hostIdentifier).slice(0, 8)}`];
  for (const c of candidatos) if (!(await repo.hostDeAtivoEmUso(c))) return c;
  return `${limpo}-${gerarTokenLink().slice(0, 12)}`;
}

/**
 * Inscricao (enroll). Segredo certo: devolve a chave da estacao e guarda so o hash dela.
 * A mesma estacao (mesmo host_identifier) pode se reinscrever: ganha chave nova e a antiga
 * deixa de valer — e o que o osquery faz quando perde a chave ou recebe node_invalid.
 */
export async function inscrever(dados: { segredo: unknown; hostIdentifier: string; hostDetails: unknown }): Promise<string> {
  // #9: se o enroll_secret tem a cara de um codigo de vinculo (BLT-...), ele E o segredo daquela
  // estacao (uso unico, emitido no painel); nao depende do OSQUERY_ENROLL_SECRET da org.
  if (ehCodigoVinculo(dados.segredo)) return inscreverComVinculo(dados);

  const esperado = segredoConfigurado();
  if (!esperado) falhar(503, 'Inscrição de estações desligada no servidor', 'INSCRICAO_DESLIGADA');
  if (typeof dados.segredo !== 'string' || !segredoConfere(dados.segredo.trim(), esperado))
    falhar(401, 'Segredo de inscrição inválido', 'SEGREDO_INVALIDO');

  const detalhes = detalhesInscricao.parse(dados.hostDetails ?? {});
  const so = sistemaDe(detalhes.os_version, 'Desconhecido');
  const nodeKey = gerarTokenLink();
  const nodeKeyHash = hashToken(nodeKey);

  const existente = await repo.buscarPorHostIdentifier(dados.hostIdentifier);
  if (existente) {
    await repo.reinscrever(existente.id, nodeKeyHash, so);
    await registrarAuditoria(null, 'INSCREVER_ESTACAO', `host_identifier=${dados.hostIdentifier}; reinscrição; ativo=${existente.assetId}`);
    return nodeKey;
  }

  const hostname = detalhes.system_info?.hostname ?? dados.hostIdentifier;
  const nome = (detalhes.system_info?.computer_name ?? hostname).slice(0, 255);
  const estacao = await repo.criarComAtivo({
    ativo: { nome, host: await hostLivre(hostname, dados.hostIdentifier) },
    hostIdentifier: dados.hostIdentifier,
    nodeKeyHash,
    so,
  });
  await registrarAuditoria(null, 'INSCREVER_ESTACAO', `host_identifier=${dados.hostIdentifier}; ativo=${estacao.assetId}`);
  return nodeKey;
}

/**
 * Inscricao por codigo de vinculo (#9): o codigo e consumido (uso unico, TTL 24h) e o ativo-estacao
 * nasce — ou e reinscrito — com os metadados da emissao (nome, host, ip, responsavel), em vez do
 * nome vindo do hostname. Codigo desconhecido, expirado ou ja usado: 401 SEGREDO_INVALIDO, sem
 * distinguir os tres (evita enumeracao). O consumo e atomico no repository (trava + relogio DT10).
 */
async function inscreverComVinculo(dados: { segredo: unknown; hostIdentifier: string; hostDetails: unknown }): Promise<string> {
  const detalhes = detalhesInscricao.parse(dados.hostDetails ?? {});
  const so = sistemaDe(detalhes.os_version, 'Desconhecido');
  const nodeKey = gerarTokenLink();
  const hostname = detalhes.system_info?.hostname ?? dados.hostIdentifier;
  const r = await vinculoRepo.consumir({
    hash: codigoHash(dados.segredo as string),
    hostIdentifier: dados.hostIdentifier,
    nodeKeyHash: hashToken(nodeKey),
    so,
    hostname,
  });
  if (!r) falhar(401, 'Segredo de inscrição inválido', 'SEGREDO_INVALIDO');
  await registrarAuditoria(null, 'INSCREVER_ESTACAO', `host_identifier=${dados.hostIdentifier}; via vínculo; ativo=${r.assetId}`);
  return nodeKey;
}

/** Estacao dona da chave, ou null (chave desconhecida: o osquery deve se reinscrever). */
export function estacaoDaChave(nodeKey: string): Promise<Estacao | null> {
  return repo.buscarPorNodeKeyHash(hashToken(nodeKey));
}

/** Configuracao para uma estacao inscrita; null se a chave nao vale. */
export async function configuracaoDaEstacao(nodeKey: string) {
  const estacao = await estacaoDaChave(nodeKey);
  if (!estacao) return null;
  await repo.marcarVista(estacao.id);
  return await configuracao();
}

function programasDe(linhas: Record<string, unknown>[]): ItemPrograma[] {
  const vistos = new Map<string, ItemPrograma>();
  for (const l of linhas) {
    const r = linhaPrograma.safeParse(l);
    if (!r.success) continue;
    const origem = r.data.origem && r.data.origem !== r.data.name ? r.data.origem : null;
    const item = { nome: r.data.name, versao: r.data.version, fornecedor: r.data.fornecedor, pacoteOrigem: origem };
    vistos.set(`${item.nome}\u0001${item.versao}`, item);
  }
  return [...vistos.values()];
}

function portasDe(linhas: Record<string, unknown>[]): ItemPorta[] {
  const vistas = new Map<string, ItemPorta>();
  for (const l of linhas) {
    const r = linhaPorta.safeParse(l);
    if (!r.success) continue;
    const item = { porta: r.data.port, protocolo: PROTOCOLOS[r.data.protocol], endereco: r.data.address, processo: r.data.processo };
    vistas.set(`${item.porta}/${item.protocolo}/${item.endereco}`, item);
  }
  return [...vistas.values()];
}

/**
 * Recebimento de logs. `status` so atualiza o visto-por-ultimo; `result` com snapshot das
 * queries do Baluarte substitui o inventario da categoria. Eventos de outras queries ou
 * fora do formato sao ignorados (o osquery nao reenviaria nada diferente). Programas novos
 * disparam o cruzamento com as bases de vulnerabilidades (B14) em segundo plano. Devolve
 * false se a chave nao vale.
 */
export async function receberLog(nodeKey: string, tipo: string, eventos: unknown[]): Promise<boolean> {
  const estacao = await estacaoDaChave(nodeKey);
  if (!estacao) return false;
  if (tipo !== 'result') {
    await repo.marcarVista(estacao.id);
    return true;
  }
  let gravou = false;
  let programasNovos = false;
  for (const bruto of eventos) {
    const ev = eventoResultado.safeParse(bruto);
    if (!ev.success || !ev.data.snapshot) continue;
    const linhas = ev.data.snapshot;
    const deteccao = deteccaoDaConsulta(ev.data.name);
    if (deteccao) {
      await registrarDeteccoes(estacao, deteccao, linhas);
      gravou = true;
      continue;
    }
    const q = QUERIES[ev.data.name];
    if (!q) continue;
    if (q.categoria === 'programas' && q.fonte) {
      await repo.substituirProgramas(estacao.id, q.fonte, programasDe(linhas));
      programasNovos = true;
    } else if (q.categoria === 'portas') await repo.substituirPortas(estacao.id, portasDe(linhas));
    else if (q.categoria === 'sistema') {
      const linha = linhaSistema.safeParse(linhas[0] ?? {});
      if (!linha.success || !linha.data.name) continue;
      await repo.atualizarSistema(estacao.id, sistemaDe(linha.data, estacao.sistema));
    }
    gravou = true;
  }
  if (!gravou) await repo.marcarVista(estacao.id);
  // B14: inventario de programas novo -> cruzamento com as bases de vulnerabilidades, sem
  // segurar a resposta ao agente (e sem rodar onde o processo congela depois de responder).
  if (programasNovos) verificarEmSegundoPlano(estacao.id);
  // W04: o logger dos agentes e um dos relogios da avaliacao (estacao offline), com intervalo minimo.
  solicitarAvaliacao('leitura');
  return true;
}

const ARQUIVOS_DE_REGRAS = new Set(Object.values(ARQUIVO_REGRAS_YARA));

function deteccoesDe(deteccao: DeteccaoMalware, linhas: Record<string, unknown>[]): ItemDeteccao[] {
  const vistas = new Map<string, ItemDeteccao>();
  for (const l of linhas) {
    if (vistas.size >= MAX_DETECCOES_POR_COLETA) break;
    const r = linhaDeteccao.safeParse(l);
    if (!r.success) continue;
    if (ARQUIVOS_DE_REGRAS.has(r.data.caminho)) continue; // a sentinela nunca e deteccao
    const regras = deteccao === 'HASH' ? REGRA_HASH_CONHECIDO : r.data.regras;
    if (!regras) continue; // YARA sem regra que casou nao e deteccao
    vistas.set(r.data.caminho, { caminho: r.data.caminho, sha256: r.data.sha256, regras });
  }
  return [...vistas.values()];
}

/** A linha da sentinela (o proprio arquivo de regras, casado pela regra do marcador) veio? */
function yaraRodou(linhas: Record<string, unknown>[]): boolean {
  return linhas.some(
    (l) =>
      typeof l.caminho === 'string' &&
      ARQUIVOS_DE_REGRAS.has(l.caminho) &&
      typeof l.regras === 'string' &&
      l.regras.split(',').map((x) => x.trim()).includes(REGRA_SENTINELA_YARA),
  );
}

const descrever = (d: { caminho: string; sha256: string | null; regras: string }) =>
  `${d.caminho} (regra: ${d.regras}; sha256: ${d.sha256 ?? 'desconhecido'})`;

/**
 * Coleta de malware (W02). O snapshot da deteccao e a lista inteira do que casou agora nas
 * pastas de risco: o que e novo (ou voltou) vira deteccao ativa e o que estava ativo e nao veio
 * ganha `removidaEm`. Nao apagar nada: "nao consta mais na coleta" e remocao NAO confirmada
 * (o arquivo pode ter sido movido para fora das pastas, ou a coleta falhou). A auditoria registra
 * as duas coisas, sem autor (feito pelo proprio Baluarte).
 */
export async function registrarDeteccoes(estacao: Estacao, deteccao: DeteccaoMalware, linhas: Record<string, unknown>[]) {
  // YARA sem a linha da sentinela: as regras nao carregaram (estacao sem o arquivo de regras, de
  // antes do W02, ou regra que nao compila) e o vazio NAO quer dizer "nada encontrado". Nada e
  // gravado nem marcado como fora da coleta; so o contato da estacao conta.
  if (deteccao === 'YARA' && !yaraRodou(linhas)) {
    avisarUmaVez(
      `sentinela:${estacao.id}`,
      `[agente] estação ${estacao.hostIdentifier}: a procura YARA não rodou (sem o arquivo de regras do Baluarte ou regra que não compila); rode o instalador do agente de novo`,
    );
    await repo.marcarVista(estacao.id);
    return { novas: [], removidas: [], ativas: 0, yaraRodou: false };
  }
  const r = await repo.registrarDeteccoes(estacao.id, deteccao, deteccoesDe(deteccao, linhas));
  if (r.novas.length)
    await registrarAuditoria(
      null,
      'DETECTAR_MALWARE_ESTACAO',
      `estação ${estacao.hostIdentifier} (ativo ${estacao.assetId}); ${deteccao}; ${r.novas.length} arquivo(s): ${r.novas.map(descrever).join(' | ')}`.slice(0, 4000),
    );
  if (r.removidas.length)
    await registrarAuditoria(
      null,
      'MALWARE_ESTACAO_FORA_DA_COLETA',
      `estação ${estacao.hostIdentifier} (ativo ${estacao.assetId}); ${deteccao}; ${r.removidas.length} arquivo(s) não constam mais na coleta (remoção não confirmada): ${r.removidas.map(descrever).join(' | ')}`.slice(0, 4000),
    );
  return { ...r, yaraRodou: deteccao === 'YARA' ? true : null };
}
