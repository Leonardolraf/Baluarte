import type { Prisma } from '@prisma/client';
import { cveValido, cweValido, faixaCvss, notaCvss } from '../services/cvss.service.js';
import { vetorBase31 } from './cruzamento.model.js';
import type { PassoRemediacao } from './catalogoAchado.model.js';

// Varredura web REAL (W01): allowlist de alvos e conversao da saida do OWASP ZAP e do Nuclei
// em Finding. Tudo aqui e puro (sem rede, sem banco): o worker (services/varreduraReal.service.ts)
// chama os scanners e grava; os testes de unidade usam a saida real guardada em
// tests/fixtures/varredura-real/.
//
// Regras do achado (as mesmas do catalogo simulado e do cruzamento B14):
//  - a nota CVSS SEMPRE sai do vetor 3.1 (cvss.service.ts); nunca e digitada nem copiada;
//  - categoria OWASP 2021 obrigatoria; CWE/CVE so se tiverem o formato das CHECKs do banco;
//  - evidencia diz de qual ferramenta, regra e URL veio, e se o vetor e de referencia.

// ---- Modo e allowlist ---------------------------------------------------------------

export const MODOS_VARREDURA = ['SIMULADO', 'REAL'] as const;
export type ModoVarredura = (typeof MODOS_VARREDURA)[number];

export const FERRAMENTAS = ['zap', 'nuclei'] as const;
export type Ferramenta = (typeof FERRAMENTAS)[number];

/** Configuracao invalida do modo real: a API recusa a varredura real e o worker nao sobe. */
export class ConfiguracaoVarreduraInvalida extends Error {}

/** Um alvo autorizado: o host do ativo e a URL base que o scanner usa (definida pelo operador). */
export interface AlvoAutorizado {
  host: string;
  url: string;
}

/**
 * Le a allowlist (`VARREDURA_REAL_ALVOS`): lista separada por virgula de URLs base
 * `http(s)://host[:porta]`, sem caminho, query, fragmento nem credencial. O host do ativo tem de
 * ser IGUAL ao host de uma entrada (sem curinga, sem sufixo, sem resolucao de DNS); a URL
 * varrida e a da entrada, nunca algo que o usuario digitou. Vazia = nenhum alvo. Entrada fora do
 * formato invalida a lista inteira (seguro por omissao: nada e varrido com configuracao duvidosa).
 */
export function lerAlvosAutorizados(valor: string | undefined): AlvoAutorizado[] {
  const entradas = (valor ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  const alvos: AlvoAutorizado[] = [];
  for (const entrada of entradas) {
    let url: URL;
    try {
      url = new URL(entrada);
    } catch {
      throw new ConfiguracaoVarreduraInvalida(`VARREDURA_REAL_ALVOS: "${entrada}" não é uma URL`);
    }
    const semCaminho = url.pathname === '/' && !entrada.replace(/^https?:\/\/[^/]*/i, '').replace(/^\/$/, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !semCaminho)
      throw new ConfiguracaoVarreduraInvalida(
        `VARREDURA_REAL_ALVOS: "${entrada}" deve ser só http(s)://host[:porta], sem caminho, query nem credencial`,
      );
    const host = url.hostname.toLowerCase();
    if (host.includes('*')) throw new ConfiguracaoVarreduraInvalida(`VARREDURA_REAL_ALVOS: curinga não é aceito ("${entrada}")`);
    if (alvos.some((a) => a.host === host))
      throw new ConfiguracaoVarreduraInvalida(`VARREDURA_REAL_ALVOS: host repetido ("${host}")`);
    alvos.push({ host, url: url.origin });
  }
  return alvos;
}

/** O alvo autorizado do host do ativo, ou null (comparacao exata, sem caixa). */
export function alvoDoHost(alvos: AlvoAutorizado[], host: string): AlvoAutorizado | null {
  const h = host.trim().toLowerCase();
  return alvos.find((a) => a.host === h) ?? null;
}

/** Ferramentas ligadas (`VARREDURA_REAL_FERRAMENTAS`, padrao "zap,nuclei"). */
export function lerFerramentas(valor: string | undefined): Ferramenta[] {
  const lista = (valor?.trim() ? valor : 'zap,nuclei').split(',').map((f) => f.trim().toLowerCase()).filter(Boolean);
  const invalidas = lista.filter((f) => !(FERRAMENTAS as readonly string[]).includes(f));
  if (invalidas.length || lista.length === 0)
    throw new ConfiguracaoVarreduraInvalida(`VARREDURA_REAL_FERRAMENTAS: use zap, nuclei ou os dois (recebido "${valor}")`);
  return [...new Set(lista)] as Ferramenta[];
}

// ---- OWASP Top 10 2021 ----------------------------------------------------------------

export const OWASP_2021: Record<string, string> = {
  A01: 'Broken Access Control',
  A02: 'Cryptographic Failures',
  A03: 'Injection',
  A04: 'Insecure Design',
  A05: 'Security Misconfiguration',
  A06: 'Vulnerable and Outdated Components',
  A07: 'Identification and Authentication Failures',
  A08: 'Software and Data Integrity Failures',
  A09: 'Security Logging and Monitoring Failures',
  A10: 'Server-Side Request Forgery (SSRF)',
};

export function categoriaOwasp(codigo: string): string {
  return `${codigo}:2021 - ${OWASP_2021[codigo]}`;
}

/**
 * CWE -> categoria do Top 10 2021, pela lista de CWEs mapeados de cada categoria publicada pela
 * OWASP (owasp.org/Top10, secao "List of Mapped CWEs"). Usada quando a ferramenta nao traz a
 * categoria (o ZAP traz na etiqueta OWASP_2021_Axx; o Nuclei nao).
 */
const CWES_POR_CATEGORIA: Record<string, number[]> = {
  A01: [22, 23, 35, 59, 200, 201, 219, 264, 275, 276, 284, 285, 352, 359, 377, 402, 425, 441, 497, 538, 540, 548, 552, 566, 601, 639, 651, 668, 706, 862, 863, 913, 922, 1275],
  A02: [261, 296, 310, 319, 321, 322, 323, 324, 325, 326, 327, 328, 329, 330, 331, 335, 336, 337, 338, 340, 347, 523, 720, 757, 759, 760, 780, 818, 916],
  A03: [20, 74, 75, 77, 78, 79, 80, 83, 87, 88, 89, 90, 91, 93, 94, 95, 96, 97, 98, 99, 100, 113, 116, 138, 184, 470, 471, 564, 610, 643, 644, 652, 917],
  A04: [73, 183, 209, 213, 235, 256, 257, 266, 269, 280, 311, 312, 313, 316, 419, 430, 434, 444, 451, 472, 501, 522, 525, 539, 579, 598, 602, 642, 646, 650, 653, 656, 657, 799, 807, 840, 841, 927, 1021, 1173],
  A05: [2, 11, 13, 15, 16, 260, 315, 520, 526, 537, 541, 547, 611, 614, 756, 776, 942, 1004, 1032, 1174],
  A06: [937, 1035, 1104],
  A07: [255, 259, 287, 288, 290, 294, 295, 297, 300, 302, 304, 306, 307, 346, 384, 521, 613, 620, 640, 798, 940, 1216],
  A08: [345, 353, 426, 494, 502, 565, 784, 829, 830, 915],
  A09: [117, 223, 532, 778],
  A10: [918],
};
const CATEGORIA_DO_CWE = new Map<number, string>(
  Object.entries(CWES_POR_CATEGORIA).flatMap(([cat, cwes]) => cwes.map((c) => [c, cat] as [number, string])),
);

/** Categoria quando nada a define: configuracao insegura, o caso mais comum de achado de scanner web. */
export const CATEGORIA_PADRAO = 'A05';

export function categoriaDoCwe(cwe: string | null): string | null {
  const n = cwe ? Number(cwe.replace(/^CWE-/i, '')) : NaN;
  return CATEGORIA_DO_CWE.get(n) ?? null;
}

// ---- Vetor de referencia por severidade --------------------------------------------------

export type SeveridadeFerramenta = 'low' | 'medium' | 'high' | 'critical';

/**
 * Vetor CVSS 3.1 de REFERENCIA para quando a ferramenta so da a severidade (o ZAP nunca publica
 * vetor; parte dos modelos do Nuclei tambem nao). Escolhidos para a nota cair na mesma faixa que a
 * ferramenta atribuiu (baixo 3.1, medio 5.4, alto 8.2, critico 9.8; conferido em teste). A
 * evidencia do achado avisa que o vetor e de referencia, nao uma avaliacao do caso.
 */
export const VETOR_REFERENCIA: Record<SeveridadeFerramenta, string> = {
  low: 'CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:N/A:N',
  medium: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:L/I:L/A:N',
  high: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:L/A:N',
  critical: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
};

// ---- Texto ---------------------------------------------------------------------------------

/** Texto de ferramenta (pode ter HTML e quebras) em uma linha limpa, cortada em `max`. */
export function textoLimpo(valor: unknown, max: number): string {
  if (typeof valor !== 'string') return '';
  const limpo = valor
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return limpo.length > max ? `${limpo.slice(0, max - 1).trimEnd()}…` : limpo;
}

function listaDeTexto(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  if (typeof valor === 'string') return valor.split(/\s+/).filter((v) => /^https?:\/\//.test(v));
  return [];
}

function cweNormalizado(valor: unknown): string | null {
  const s = typeof valor === 'number' ? `CWE-${valor}` : typeof valor === 'string' ? valor.trim().toUpperCase() : '';
  const c = /^\d+$/.test(s) ? `CWE-${s}` : s;
  return cweValido(c) && c !== 'CWE-0' ? c : null;
}

/** Ate quantas URLs de ocorrencia vao para a evidencia (o resto vira "e mais N"). */
export const MAX_OCORRENCIAS_EVIDENCIA = 5;

// ---- Achado pronto para o Finding --------------------------------------------------------

export interface AchadoReal {
  categoriaOwasp: string;
  descricao: string;
  evidencia: string;
  cwe: string | null;
  cve: string | null;
  cvssVetor: string;
  cvss: number;
  severidade: 'Baixo' | 'Médio' | 'Alto' | 'Crítico';
  remediacao: Prisma.InputJsonValue;
}

/** Resultado da conversao: os achados e o que ficou de fora (informativo, falso positivo). */
export interface Conversao {
  achados: AchadoReal[];
  ignorados: number;
}

function montar(p: {
  categoria: string;
  descricao: string;
  evidencia: string;
  cwe: string | null;
  cve: string | null;
  vetor: string;
  remediacao: PassoRemediacao[];
}): AchadoReal {
  const cvss = notaCvss(p.vetor);
  if (cvss === null) throw new Error(`vetor CVSS inválido: ${p.vetor}`);
  return {
    categoriaOwasp: p.categoria,
    descricao: p.descricao.slice(0, 500),
    evidencia: p.evidencia.slice(0, 1000),
    cwe: p.cwe,
    cve: p.cve,
    cvssVetor: p.vetor,
    cvss,
    severidade: faixaCvss(cvss),
    remediacao: p.remediacao as unknown as Prisma.InputJsonValue,
  };
}

function passos(solucao: string, referencias: string[], fonte: string): PassoRemediacao[] {
  const lista: PassoRemediacao[] = [];
  if (solucao) lista.push({ titulo: `Correção indicada pelo ${fonte}`, descricao: solucao, esforco: 'medio' });
  else lista.push({ titulo: 'Analisar e corrigir', descricao: `O ${fonte} não indicou a correção: analisar a ocorrência na evidência e corrigir a causa no código ou na configuração.`, esforco: 'medio' });
  if (referencias.length)
    lista.push({ titulo: 'Consultar as referências', descricao: textoLimpo(referencias.slice(0, 5).join(' '), 1000), esforco: 'baixo' });
  lista.push({ titulo: 'Varrer de novo', descricao: 'Depois da correção, iniciar outra varredura real do ativo para confirmar que a ocorrência sumiu.', esforco: 'baixo' });
  return lista;
}

function ocorrencias(urls: string[]): string {
  const unicas = [...new Set(urls)];
  const mostradas = unicas.slice(0, MAX_OCORRENCIAS_EVIDENCIA).join('; ');
  const resto = unicas.length - MAX_OCORRENCIAS_EVIDENCIA;
  return resto > 0 ? `${mostradas}; e mais ${resto}` : mostradas;
}

// ---- OWASP ZAP -----------------------------------------------------------------------------

/** Alerta como sai de /JSON/alert/view/alerts/ (so os campos usados). */
export interface AlertaZap {
  pluginId?: string;
  alertRef?: string;
  name?: string;
  alert?: string;
  risk?: string;
  confidence?: string;
  cweid?: string;
  description?: string;
  solution?: string;
  reference?: string;
  url?: string;
  method?: string;
  param?: string;
  evidence?: string;
  tags?: Record<string, string>;
}

const RISCO_ZAP: Record<string, SeveridadeFerramenta | null> = {
  informational: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
};

const CONFIANCA_ZAP: Record<string, string> = {
  low: 'baixa',
  medium: 'média',
  high: 'alta',
  confirmed: 'confirmada',
};

/** Categoria do alerta: etiqueta OWASP_2021_Axx do ZAP; senao pelo CWE; senao a padrao. */
function categoriaZap(alerta: AlertaZap, cwe: string | null): { codigo: string; inferida: boolean } {
  const etiqueta = Object.keys(alerta.tags ?? {})
    .map((t) => t.match(/^OWASP_2021_(A\d{2})$/)?.[1])
    .find((c) => c && OWASP_2021[c]);
  if (etiqueta) return { codigo: etiqueta, inferida: false };
  const doCwe = categoriaDoCwe(cwe);
  return doCwe ? { codigo: doCwe, inferida: false } : { codigo: CATEGORIA_PADRAO, inferida: true };
}

/**
 * Alertas do ZAP -> achados. Um achado por tipo de alerta (alertRef, ou pluginId), com as URLs
 * das ocorrencias na evidencia. Informativo e falso positivo ficam de fora (`ignorados`).
 */
export function achadosDoZap(alertas: AlertaZap[], versaoZap: string): Conversao {
  const grupos = new Map<string, AlertaZap[]>();
  let ignorados = 0;
  for (const a of alertas) {
    const risco = RISCO_ZAP[(a.risk ?? '').toLowerCase()];
    if (!risco || (a.confidence ?? '').toLowerCase() === 'false positive') {
      ignorados += 1;
      continue;
    }
    const chave = a.alertRef || a.pluginId || a.name || a.alert || '?';
    grupos.set(chave, [...(grupos.get(chave) ?? []), a]);
  }
  const achados: AchadoReal[] = [];
  for (const [chave, grupo] of grupos) {
    const a = grupo[0];
    const risco = RISCO_ZAP[(a.risk ?? '').toLowerCase()]!;
    const nome = textoLimpo(a.name || a.alert, 200) || `Alerta ${chave} do ZAP`;
    const cwe = cweNormalizado(a.cweid);
    const cat = categoriaZap(a, cwe);
    const exemplo = grupo.find((g) => g.evidence) ?? a;
    const detalhe = [
      exemplo.method && exemplo.url ? `${exemplo.method} ${exemplo.url}` : exemplo.url,
      exemplo.param ? `parâmetro "${textoLimpo(exemplo.param, 80)}"` : '',
      exemplo.evidence ? `evidência "${textoLimpo(exemplo.evidence, 200)}"` : '',
    ].filter(Boolean).join(', ');
    const confianca = CONFIANCA_ZAP[(a.confidence ?? '').toLowerCase()] ?? textoLimpo(a.confidence, 20);
    const evidencia =
      `OWASP ZAP ${versaoZap}, regra ${a.pluginId ?? chave}${confianca ? ` (confiança ${confianca})` : ''}: ` +
      `${grupo.length} ${grupo.length === 1 ? 'ocorrência' : 'ocorrências'} em ${ocorrencias(grupo.map((g) => g.url ?? '').filter(Boolean))}. ` +
      `${detalhe ? `Exemplo: ${detalhe}. ` : ''}` +
      `Vetor CVSS de referência pelo risco "${a.risk}" do ZAP (o ZAP não publica vetor).` +
      `${cat.inferida ? ' Categoria OWASP padrão: o alerta não trouxe categoria nem CWE mapeado.' : ''}`;
    achados.push(
      montar({
        categoria: categoriaOwasp(cat.codigo),
        descricao: `${nome}: ${textoLimpo(a.description, 420)}`,
        evidencia,
        cwe,
        cve: null,
        vetor: VETOR_REFERENCIA[risco],
        remediacao: passos(textoLimpo(a.solution, 1000), listaDeTexto(a.reference), 'OWASP ZAP'),
      }),
    );
  }
  return { achados, ignorados };
}

// ---- Nuclei --------------------------------------------------------------------------------

/** Linha do -jsonl do Nuclei (so os campos usados). */
export interface ResultadoNuclei {
  'template-id'?: string;
  'matched-at'?: string;
  'matcher-name'?: string;
  'extracted-results'?: string[];
  host?: string;
  type?: string;
  info?: {
    name?: string;
    severity?: string;
    description?: string;
    remediation?: string;
    reference?: string[] | string | null;
    tags?: string[] | string;
    classification?: {
      'cve-id'?: string[] | string | null;
      'cwe-id'?: string[] | string | null;
      'cvss-metrics'?: string | null;
    };
  };
}

function primeiro(valor: string[] | string | null | undefined): string | null {
  if (Array.isArray(valor)) return valor.find((v) => typeof v === 'string' && v.trim()) ?? null;
  return typeof valor === 'string' && valor.trim() ? valor : null;
}

/** Etiquetas do Nuclei que indicam a categoria, na ordem em que sao consultadas. */
const CATEGORIA_POR_ETIQUETA: Array<[string, string]> = [
  ['ssrf', 'A10'],
  ['sqli', 'A03'],
  ['xss', 'A03'],
  ['injection', 'A03'],
  ['rce', 'A03'],
  ['lfi', 'A01'],
  ['traversal', 'A01'],
  ['idor', 'A01'],
  ['default-login', 'A07'],
  ['auth-bypass', 'A07'],
  ['cve', 'A06'],
  ['misconfig', 'A05'],
  ['exposure', 'A05'],
];

function categoriaNuclei(r: ResultadoNuclei, cwe: string | null, cve: string | null): { codigo: string; inferida: boolean } {
  if (cve) return { codigo: 'A06', inferida: false };
  const doCwe = categoriaDoCwe(cwe);
  if (doCwe) return { codigo: doCwe, inferida: false };
  const tags = (Array.isArray(r.info?.tags) ? r.info.tags : String(r.info?.tags ?? '').split(',')).map((t) => t.trim().toLowerCase());
  const porEtiqueta = CATEGORIA_POR_ETIQUETA.find(([t]) => tags.includes(t))?.[1];
  return porEtiqueta ? { codigo: porEtiqueta, inferida: false } : { codigo: CATEGORIA_PADRAO, inferida: true };
}

/**
 * Resultados do Nuclei -> achados. Um achado por modelo (template-id), com as URLs na evidencia.
 * O vetor vem da classificacao do modelo quando ela traz CVSS 3.x (3.0 convertido para 3.1,
 * como no cruzamento B14); senao, o de referencia da severidade. `info`/`unknown` ficam de fora.
 */
export function achadosDoNuclei(resultados: ResultadoNuclei[], versaoNuclei: string): Conversao {
  const grupos = new Map<string, ResultadoNuclei[]>();
  let ignorados = 0;
  for (const r of resultados) {
    const sev = (r.info?.severity ?? '').toLowerCase();
    if (!['low', 'medium', 'high', 'critical'].includes(sev) || !r['template-id']) {
      ignorados += 1;
      continue;
    }
    grupos.set(r['template-id'], [...(grupos.get(r['template-id']) ?? []), r]);
  }
  const achados: AchadoReal[] = [];
  for (const [id, grupo] of grupos) {
    const r = grupo[0];
    const sev = r.info!.severity!.toLowerCase() as SeveridadeFerramenta;
    const cl = r.info?.classification ?? {};
    const cveBruto = primeiro(cl['cve-id'])?.toUpperCase() ?? null;
    const cve = cveBruto && cveValido(cveBruto) ? cveBruto : null;
    const cwe = cweNormalizado(primeiro(cl['cwe-id']));
    const publicado = vetorBase31(cl['cvss-metrics'] ?? null);
    const vetor = publicado?.vetor ?? VETOR_REFERENCIA[sev];
    const cat = categoriaNuclei(r, cwe, cve);
    const nome = textoLimpo(r.info?.name, 200) || id;
    const extraidos = grupo.flatMap((g) => g['extracted-results'] ?? []).slice(0, 3).map((e) => textoLimpo(e, 80));
    const origemVetor = publicado
      ? `Vetor CVSS publicado no modelo${publicado.era30 ? ' (3.0; nota pela fórmula 3.1)' : ''}.`
      : `Vetor CVSS de referência pela severidade "${sev}" do modelo (o modelo não publica vetor).`;
    const evidencia =
      `Nuclei ${versaoNuclei}, modelo ${id}${r['matcher-name'] ? ` (matcher ${textoLimpo(r['matcher-name'], 60)})` : ''}: ` +
      `${grupo.length} ${grupo.length === 1 ? 'ocorrência' : 'ocorrências'} em ${ocorrencias(grupo.map((g) => g['matched-at'] ?? g.host ?? '').filter(Boolean))}. ` +
      `${extraidos.length ? `Extraído: ${extraidos.join('; ')}. ` : ''}${origemVetor}` +
      `${cat.inferida ? ' Categoria OWASP padrão: o modelo não trouxe CVE, CWE mapeado nem etiqueta conhecida.' : ''}`;
    const descricaoModelo = textoLimpo(r.info?.description, 420);
    achados.push(
      montar({
        categoria: categoriaOwasp(cat.codigo),
        descricao: descricaoModelo ? `${nome}: ${descricaoModelo}` : nome,
        evidencia,
        cwe,
        cve,
        vetor,
        remediacao: passos(textoLimpo(r.info?.remediation, 1000), listaDeTexto(r.info?.reference), 'Nuclei'),
      }),
    );
  }
  return { achados, ignorados };
}

/** Le a saida -jsonl do Nuclei (uma linha por resultado); linhas que nao sao resultado saem. */
export function lerJsonlNuclei(texto: string): ResultadoNuclei[] {
  const resultados: ResultadoNuclei[] = [];
  for (const linha of texto.split(/\r?\n/)) {
    const l = linha.trim();
    if (!l.startsWith('{')) continue;
    try {
      const obj = JSON.parse(l) as ResultadoNuclei;
      if (obj && typeof obj === 'object' && obj['template-id']) resultados.push(obj);
    } catch {
      // linha de log que nao e JSON: ignorada
    }
  }
  return resultados;
}

/** Percentual de uma linha de estatistica do Nuclei (-stats -sj), ou null. */
export function percentualNuclei(linha: string): number | null {
  const l = linha.trim();
  if (!l.startsWith('{')) return null;
  try {
    const obj = JSON.parse(l) as { percent?: unknown; 'template-id'?: unknown };
    if (obj['template-id'] !== undefined) return null;
    const p = Number(obj.percent);
    return Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null;
  } catch {
    return null;
  }
}

export interface EstatisticaNuclei {
  requisicoes: number;
  erros: number;
}

/** Requisicoes e erros de uma linha de estatistica do Nuclei, ou null. */
export function estatisticaNuclei(linha: string): EstatisticaNuclei | null {
  try {
    const obj = JSON.parse(linha.trim()) as { requests?: unknown; errors?: unknown; percent?: unknown };
    const requisicoes = Number(obj.requests);
    const erros = Number(obj.errors);
    return obj.percent !== undefined && Number.isFinite(requisicoes) && Number.isFinite(erros) ? { requisicoes, erros } : null;
  } catch {
    return null;
  }
}

/** Fracao de erros acima da qual o resultado do Nuclei nao vale (o alvo nao respondeu). */
export const FRACAO_MAXIMA_ERROS_NUCLEI = 0.5;

export function alvoNaoRespondeu(e: EstatisticaNuclei): boolean {
  return e.requisicoes > 0 && e.erros / e.requisicoes > FRACAO_MAXIMA_ERROS_NUCLEI;
}

// ---- Progresso do worker -------------------------------------------------------------------

/** Faixas do progresso de cada fase (o total so chega a 100 quando os achados estao gravados). */
export const FAIXAS_PROGRESSO = {
  preparando: [1, 3],
  zapSpider: [3, 40],
  zapPassivo: [40, 50],
  nuclei: [50, 95],
  gravando: [95, 99],
} as const;
export type FaseVarredura = keyof typeof FAIXAS_PROGRESSO;

/** Progresso total a partir do percentual da fase (com ZAP e Nuclei, ou com so um deles). */
export function progressoDaFase(fase: FaseVarredura, percentual: number, ferramentas: Ferramenta[]): number {
  let [ini, fim]: [number, number] = [...FAIXAS_PROGRESSO[fase]];
  // Com uma ferramenta so, a fase dela ocupa toda a faixa do meio (3 a 95).
  if (ferramentas.length === 1) {
    if (fase === 'zapSpider') [ini, fim] = [3, 80];
    else if (fase === 'zapPassivo') [ini, fim] = [80, 95];
    else if (fase === 'nuclei') [ini, fim] = [3, 95];
  }
  const p = Math.max(0, Math.min(100, percentual));
  return Math.min(99, Math.max(1, Math.round(ini + ((fim - ini) * p) / 100)));
}

export const ETAPA_REAL = {
  fila: 'Na fila (worker)',
  preparando: 'Preparando o OWASP ZAP',
  zapSpider: 'OWASP ZAP: mapeando o site',
  zapPassivo: 'OWASP ZAP: análise passiva',
  nuclei: 'Nuclei: testando modelos',
  gravando: 'Gravando os achados',
  concluida: 'Concluída',
  falhou: 'Falhou',
} as const;
