import { z } from 'zod';
import type { Workstation, WorkstationPort, WorkstationSoftware } from '@prisma/client';
import { regra, texto, umDe } from '../utils/esquemas.js';

// Model do agente de estacao (B07): o osquery falando com o servidor pelo plugin "tls"
// (https://osquery.readthedocs.io/en/stable/deployment/remote/). Tipos do dominio, regras
// zod do corpo de cada endpoint (enroll, config, logger) e a configuracao entregue ao agente.

/** Estacao inscrita (tabela Workstation). */
export type Estacao = Workstation;
export type ProgramaEstacao = WorkstationSoftware;
export type PortaEstacao = WorkstationPort;

// ---- Regras de entrada (na ordem em que sao conferidas) -------------------------

/** Chave da estacao como o servidor a entrega: 256 bits em hexadecimal. */
const nodeKey = z.string().regex(/^[0-9a-f]{64}$/);

/** POST /agentes/osquery/enroll. O segredo ausente nao e erro de formato: vira 401 no service. */
export const INSCRICAO = [
  regra('enroll_secret', z.string().max(1024).optional(), 'Segredo de inscrição inválido', 'SEGREDO_INVALIDO'),
  regra('host_identifier', texto.pipe(z.string().max(255)), 'Identificador da estação inválido', 'HOST_IDENTIFIER_INVALIDO'),
  regra('host_details', z.record(z.string(), z.unknown()).optional(), 'Detalhes da estação inválidos', 'HOST_DETAILS_INVALIDO'),
];

/** POST /agentes/osquery/config. */
export const CONFIG = [regra('node_key', nodeKey, 'Chave da estação inválida', 'NODE_KEY_INVALIDA')];

export const TIPOS_LOG = ['result', 'status'];
/** Limite de eventos por envio (o osquery manda no maximo --logger_tls_max_lines, 1024 por padrao). */
export const MAX_EVENTOS_LOG = 5000;

/** POST /agentes/osquery/logger. */
export const LOGGER = [
  regra('node_key', nodeKey, 'Chave da estação inválida', 'NODE_KEY_INVALIDA'),
  regra('log_type', umDe(TIPOS_LOG), 'Tipo de log inválido', 'LOG_TYPE_INVALIDO'),
  regra('data', z.array(z.unknown()).max(MAX_EVENTOS_LOG), 'Dados do log inválidos', 'DATA_INVALIDO'),
];

// ---- Configuracao entregue ao osquery -------------------------------------------

export type CategoriaQuery = 'programas' | 'sistema' | 'portas' | 'arquivos';
export const FONTES_PROGRAMA = ['programs', 'deb_packages', 'rpm_packages', 'apps'] as const;
export type FontePrograma = (typeof FONTES_PROGRAMA)[number];

interface QueryAgendada {
  query: string;
  /** Filtro de plataforma do osquery (a query so roda nesse sistema). */
  platform?: 'windows' | 'linux' | 'darwin';
  categoria: CategoriaQuery;
  fonte?: FontePrograma;
  /** So na categoria arquivos (W02): como o arquivo foi reconhecido como malicioso. */
  deteccao?: DeteccaoMalware;
}

/**
 * Queries do inventario. Todas rodam como snapshot: cada resultado traz a lista inteira e
 * substitui a anterior da mesma fonte (o servidor guarda so o inventario mais recente).
 * As colunas saem com os nomes que o service le (name, version, fornecedor...).
 */
export const QUERIES: Record<string, QueryAgendada> = {
  baluarte_programas_windows: {
    query: 'SELECT name, version, publisher AS fornecedor FROM programs;',
    platform: 'windows',
    categoria: 'programas',
    fonte: 'programs',
  },
  baluarte_programas_deb: {
    // source: pacote-fonte, que e como o Debian e o Ubuntu indexam as vulnerabilidades no OSV (B14).
    query: 'SELECT name, version, maintainer AS fornecedor, source AS origem FROM deb_packages;',
    platform: 'linux',
    categoria: 'programas',
    fonte: 'deb_packages',
  },
  baluarte_programas_rpm: {
    // Versao completa epoch:versao-release: sem a epoch, o OSV compararia "3.0.7-27.el9" com
    // "1:3.0.7-25.el9_3" e daria o pacote ja corrigido como vulneravel (B14).
    query:
      "SELECT name, CASE WHEN CAST(epoch AS INTEGER) > 0 THEN epoch || ':' ELSE '' END || version || CASE WHEN release = '' THEN '' ELSE '-' || release END AS version, vendor AS fornecedor FROM rpm_packages;",
    platform: 'linux',
    categoria: 'programas',
    fonte: 'rpm_packages',
  },
  baluarte_programas_macos: {
    query: 'SELECT name, bundle_short_version AS version, bundle_identifier AS fornecedor FROM apps;',
    platform: 'darwin',
    categoria: 'programas',
    fonte: 'apps',
  },
  baluarte_sistema: {
    query: 'SELECT name, version, build, platform FROM os_version;',
    categoria: 'sistema',
  },
  baluarte_portas: {
    query:
      'SELECT DISTINCT lp.port, lp.protocol, lp.address, p.name AS processo FROM listening_ports lp LEFT JOIN processes p ON p.pid = lp.pid WHERE lp.port > 0;',
    categoria: 'portas',
  },
};

/**
 * Intervalo-base das queries (o dos programas): 1 h em producao, 5 min fora dela.
 * OSQUERY_INTERVALO_S muda. As outras categorias derivam dele (FATOR_INTERVALO).
 * ATENCAO: o aviso de monitoramento (models/avisoMonitoramento.model.ts) escreve a frequencia
 * de producao a partir deste valor e de FATOR_INTERVALO. Mudar o agendamento de producao muda o
 * TEXTO do aviso e exige VERSAO_AVISO nova e HASH_TEXTO_AVISO novo (a ciencia e por versao);
 * tests/unidade/hash-aviso.test.ts falha ate isso ser feito.
 */
export const INTERVALO_PRODUCAO_S = 3600;
export const INTERVALO_DEV_S = 300;
export const INTERVALO_MIN_S = 60;
export const INTERVALO_MAX_S = 86400;

/**
 * Peso de cada categoria sobre o intervalo-base (B08), para a coleta nao pesar na maquina:
 *  - portas: o que mais muda e o que mais interessa a seguranca (um servico novo escutando),
 *    e a consulta e barata -> 1/4 do base (15 min em producao);
 *  - programas: muda pouco e a lista e grande (Windows: registro; Linux: dpkg/rpm) -> o base (1 h);
 *  - sistema: so muda com atualizacao do SO, e a inscricao ja manda a versao -> 6x o base (6 h);
 *  - arquivos (W02, malware nas pastas de risco): le e hasheia os arquivos de Downloads e dos
 *    temporarios, a consulta mais cara do agente -> 2x o base (2 h), para nao pesar na maquina
 *    nem acionar o watchdog do osquery.
 * O resultado fica entre INTERVALO_MIN_S e INTERVALO_MAX_S (o SO e lido ao menos 1x por dia).
 * ATENCAO: mudar um fator muda a frequencia escrita no aviso de monitoramento, logo o texto, e
 * exige VERSAO_AVISO e HASH_TEXTO_AVISO novos (ver INTERVALO_PRODUCAO_S).
 */
export const FATOR_INTERVALO: Record<CategoriaQuery, number> = { portas: 0.25, programas: 1, sistema: 6, arquivos: 2 };

/**
 * Intervalo de uma categoria sobre um intervalo-base: base x FATOR_INTERVALO, entre o minimo
 * e o maximo. Puro: o service o usa com o base do ambiente e o aviso de monitoramento (B18)
 * com o de producao, entao o texto e a configuracao entregue ao agente saem da mesma conta.
 */
export function intervaloDaCategoriaNoBase(categoria: CategoriaQuery, base: number): number {
  const s = Math.round(base * FATOR_INTERVALO[categoria]);
  return Math.min(INTERVALO_MAX_S, Math.max(INTERVALO_MIN_S, s));
}

/**
 * Espalha cada execucao em ate +-10% do intervalo, para as estacoes nao coletarem juntas.
 * ATENCAO: o aviso de monitoramento escreve este percentual ("em ate cerca de 10%"); mudar o
 * valor muda o texto do aviso e exige VERSAO_AVISO e HASH_TEXTO_AVISO novos.
 */
export const SPLAY_PERCENTUAL = 10;

// ---- Formato dos dados recebidos ------------------------------------------------

/** Evento de resultado do osquery (so o que o servidor usa; o resto e ignorado). */
export const eventoResultado = z.object({
  name: z.string(),
  snapshot: z.array(z.record(z.string(), z.unknown())).optional(),
});

const campo = (max: number) => z.string().trim().max(max);
// Coluna ausente vale como vazia (o zod 4 recusaria a linha inteira): o osquery com a
// configuracao anterior a uma coluna nova (ex.: source do deb, B14) continua sendo aceito.
const opcionalTexto = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null));

export const linhaPrograma = z.object({
  name: campo(512).min(1),
  version: opcionalTexto(255).transform((v) => v ?? ''),
  fornecedor: opcionalTexto(255),
  origem: opcionalTexto(512),
});

export const linhaSistema = z.object({
  name: opcionalTexto(255),
  version: opcionalTexto(255),
  build: opcionalTexto(255),
  platform: opcionalTexto(64),
});

/** protocol do listening_ports e o numero IP do protocolo (6 = TCP, 17 = UDP). */
export const PROTOCOLOS: Record<string, 'TCP' | 'UDP'> = { '6': 'TCP', '17': 'UDP' };

export const linhaPorta = z.object({
  port: z.coerce.number().int().min(1).max(65535),
  protocol: z.coerce.string().refine((p) => p in PROTOCOLOS),
  address: campo(64),
  processo: opcionalTexto(255),
});

/** host_details da inscricao: as tabelas os_version e system_info que o osquery manda. */
export const detalhesInscricao = z
  .object({
    os_version: linhaSistema.partial().optional().catch(undefined),
    system_info: z
      .object({ hostname: opcionalTexto(253), computer_name: opcionalTexto(255) })
      .partial()
      .optional()
      .catch(undefined),
  })
  .catch({});

export interface SistemaOperacional {
  sistema: string;
  soNome: string | null;
  soVersao: string | null;
  soBuild: string | null;
  soPlataforma: string | null;
}

export interface ItemPrograma {
  nome: string;
  versao: string;
  fornecedor: string | null;
  /** Pacote-fonte do deb (coluna source); null quando e o proprio nome ou nos outros sistemas. */
  pacoteOrigem: string | null;
}

export interface ItemPorta {
  porta: number;
  protocolo: 'TCP' | 'UDP';
  endereco: string;
  processo: string | null;
}

// ---- Malware nas pastas de risco da estacao (W02) ---------------------------------
//
// O agente procura arquivo malicioso SO em pastas de risco (downloads e temporarios), nunca no
// disco inteiro (desempenho e privacidade), e de dois jeitos:
//  - YARA: a tabela `yara` do osquery com as regras proprias do Baluarte (antivirus/regras/
//    baluarte_*.yar, as mesmas que o ClamAV carrega, B23). O osquery 5.23 (a versao fixa do B08)
//    so le regra de ARQUIVO na estacao (`sigfile`/`sig_group`; `sigrule` e `sigurl` nao existem
//    nele, medido na validacao em conteiner): o instalador grava as regras em ARQUIVO_REGRAS_YARA
//    e a consulta aponta para la. Estacao instalada antes do W02 nao tem o arquivo ate o
//    instalador rodar de novo; ver SENTINELA_YARA;
//  - HASH: `file` + `hash`, comparando o SHA-256 com a lista de arquivos ja tidos como maliciosos
//    (os SHA-256 que o ClamAV do Baluarte deu como AMEACA, B17, mais AGENTE_MALWARE_HASHES).
// O filtro roda NA estacao (`y.count > 0`, `h.sha256 IN (...)`): so o que casou sai da maquina, e
// so caminho, SHA-256 e regra; o conteudo nunca. A `yara_events` nao e usada: exige o subsistema
// de eventos do osquery, que as flags do agente desligam (--disable_events, B08) e que monitoraria
// os arquivos continuamente, mais do que o aviso de monitoramento promete.
// ATENCAO: o catalogo de pastas, o limite de tamanho e o que sai da estacao estao escritos no
// aviso de monitoramento (models/avisoMonitoramento.model.ts); mudar exige VERSAO_AVISO nova.

export const DETECCOES_MALWARE = ['YARA', 'HASH'] as const;
export type DeteccaoMalware = (typeof DETECCOES_MALWARE)[number];
export const PLATAFORMAS_AGENTE = ['windows', 'linux', 'darwin'] as const;
export type PlataformaAgente = (typeof PLATAFORMAS_AGENTE)[number];

/**
 * Catalogo FIXO das pastas de risco, por plataforma, no padrao LIKE do osquery (`%` = um nivel,
 * `%%` = qualquer profundidade). A configuracao (AGENTE_MALWARE_PASTAS) so escolhe um subconjunto
 * dele: nenhuma pasta fora daqui chega ao agente, entao o aviso de monitoramento nao fica velho.
 */
export const PASTAS_RISCO = {
  downloads: {
    windows: ['C:\\Users\\%\\Downloads\\%%'],
    linux: ['/home/%/Downloads/%%', '/root/Downloads/%%'],
    darwin: ['/Users/%/Downloads/%%'],
  },
  temp: {
    windows: ['C:\\Users\\%\\AppData\\Local\\Temp\\%%', 'C:\\Windows\\Temp\\%%'],
    linux: ['/tmp/%%', '/var/tmp/%%'],
    darwin: ['/private/tmp/%%', '/private/var/tmp/%%'],
  },
} as const satisfies Record<string, Record<PlataformaAgente, readonly string[]>>;
export type PastaRisco = keyof typeof PASTAS_RISCO;
export const PASTAS_RISCO_PADRAO: PastaRisco[] = ['downloads', 'temp'];

/** Arquivo maior que isso nao e lido (nem pelo YARA nem pelo hash): 50 MiB. */
export const TAMANHO_MAXIMO_ARQUIVO_MALWARE = 50 * 1024 * 1024;
/** Teto de SHA-256 conhecidos entregues ao agente (a lista vai no SQL). */
export const MAX_HASHES_CONHECIDOS = 500;
/** Teto de deteccoes aceitas por coleta de uma estacao (o resto e ignorado). */
export const MAX_DETECCOES_POR_COLETA = 500;
export const TAMANHO_MAXIMO_CAMINHO = 1024;
export const TAMANHO_MAXIMO_REGRAS = 512;
/** Rotulo da deteccao por hash (no lugar do nome da regra YARA). */
export const REGRA_HASH_CONHECIDO = 'SHA256_CONHECIDO';

/**
 * AGENTE_MALWARE_PASTAS: lista separada por virgula de pastas do catalogo (padrao: todas);
 * `nenhuma` desliga a procura. Nome fora do catalogo e ignorado e devolvido em `desconhecidas`
 * (o service avisa no log): nunca vira caminho.
 */
export function pastasDeRisco(valor: string | undefined): { pastas: PastaRisco[]; desconhecidas: string[] } {
  const bruto = (valor ?? '').trim().toLowerCase();
  if (!bruto) return { pastas: [...PASTAS_RISCO_PADRAO], desconhecidas: [] };
  if (bruto === 'nenhuma') return { pastas: [], desconhecidas: [] };
  const pastas: PastaRisco[] = [];
  const desconhecidas: string[] = [];
  for (const nome of bruto.split(',').map((n) => n.trim()).filter(Boolean)) {
    if (Object.hasOwn(PASTAS_RISCO, nome)) {
      if (!pastas.includes(nome as PastaRisco)) pastas.push(nome as PastaRisco);
    } else desconhecidas.push(nome);
  }
  return { pastas, desconhecidas };
}

const SHA256 = /^[0-9a-f]{64}$/;

/** SHA-256 validos, em minusculas e sem repeticao (o resto e descartado). */
export function hashesValidos(lista: Iterable<string>): string[] {
  const vistos = new Set<string>();
  for (const h of lista) {
    const n = String(h).trim().toLowerCase();
    if (SHA256.test(n)) vistos.add(n);
  }
  return [...vistos];
}

/** Literal SQL (SQLite do osquery): aspas simples dobradas. */
export function literalSql(texto: string): string {
  return `'${texto.replaceAll("'", "''")}'`;
}

/**
 * Onde o instalador do agente grava as regras YARA do Baluarte (os `baluarte_*.yar` juntos num
 * arquivo so), por plataforma. agente/instalar-agente.sh e instalar-agente.ps1 usam os mesmos
 * caminhos; mudar aqui exige mudar la. macOS nao tem instalador: o caminho e o do pacote oficial.
 */
export const ARQUIVO_REGRAS_YARA: Record<PlataformaAgente, string> = {
  windows: 'C:\\Program Files\\osquery\\baluarte-yara.yar',
  linux: '/etc/osquery/baluarte-yara.yar',
  darwin: '/var/osquery/baluarte-yara.yar',
};

/**
 * Prova de que a procura YARA rodou de verdade. Sem o arquivo de regras (estacao instalada antes
 * do W02) ou com regra que nao compila, o osquery so registra o erro no log da estacao e a consulta
 * devolve VAZIO, igual a "nada encontrado"; tratar isso como coleta limpa marcaria as deteccoes
 * como fora da coleta sem ninguem ter verificado nada. Por isso a consulta YARA tem um ramo que
 * varre o PROPRIO arquivo de regras com elas: ele contem o marcador de teste (regra
 * BaluarteMarcadorTeste), entao a linha dele so vem se as regras carregaram e o YARA rodou. Sem
 * essa linha, o servidor nao grava nada da coleta (agente.service.ts#registrarDeteccoes).
 */
export const REGRA_SENTINELA_YARA = 'BaluarteMarcadorTeste';

function caminhosDa(plataforma: PlataformaAgente, pastas: PastaRisco[]): string[] {
  return pastas.flatMap((p) => PASTAS_RISCO[p][plataforma]);
}

/** Filtro comum: so arquivo regular, ate o tamanho maximo, dentro do padrao. */
const filtroArquivo = (padrao: string) =>
  `f.path LIKE ${literalSql(padrao)} AND f.type = 'regular' AND f.size <= ${TAMANHO_MAXIMO_ARQUIVO_MALWARE}`;

/**
 * Consultas de malware da configuracao (W02). Uma por plataforma e deteccao; cada pasta e um
 * ramo do UNION ALL (o osquery so empurra para a tabela um padrao LIKE por varredura); a YARA
 * tem ainda o ramo da sentinela (REGRA_SENTINELA_YARA). Sem pastas, nada e agendado; sem hashes
 * conhecidos, so a YARA.
 */
export function consultasMalware(opcoes: { pastas: PastaRisco[]; hashes: string[] }): Record<string, QueryAgendada> {
  const consultas: Record<string, QueryAgendada> = {};
  if (!opcoes.pastas.length) return consultas;
  for (const plataforma of PLATAFORMAS_AGENTE) {
    const caminhos = caminhosDa(plataforma, opcoes.pastas);
    {
      const regras = literalSql(ARQUIVO_REGRAS_YARA[plataforma]);
      const ramo = (filtro: string) =>
        `SELECT f.path AS caminho, h.sha256 AS sha256, y.matches AS regras FROM file f JOIN yara y ON y.path = f.path JOIN hash h ON h.path = f.path WHERE ${filtro} AND y.sigfile = ${regras} AND y.count > 0`;
      consultas[`baluarte_malware_yara_${plataforma}`] = {
        query: [`f.path = ${regras}`, ...caminhos.map(filtroArquivo)].map(ramo).join(' UNION ALL ') + ';',
        platform: plataforma,
        categoria: 'arquivos',
        deteccao: 'YARA',
      };
    }
    if (opcoes.hashes.length) {
      const lista = opcoes.hashes.map(literalSql).join(', ');
      consultas[`baluarte_malware_hash_${plataforma}`] = {
        query:
          caminhos
            .map(
              (c) =>
                `SELECT f.path AS caminho, h.sha256 AS sha256 FROM file f JOIN hash h ON h.path = f.path WHERE ${filtroArquivo(c)} AND h.sha256 IN (${lista})`,
            )
            .join(' UNION ALL ') + ';',
        platform: plataforma,
        categoria: 'arquivos',
        deteccao: 'HASH',
      };
    }
  }
  return consultas;
}

/** Nome de consulta de malware -> deteccao (o nome e fixo; o SQL muda com a configuracao). */
export function deteccaoDaConsulta(nome: string): DeteccaoMalware | null {
  const m = /^baluarte_malware_(yara|hash)_(windows|linux|darwin)$/.exec(nome);
  return m ? (m[1] === 'yara' ? 'YARA' : 'HASH') : null;
}

/** Linha de deteccao enviada pelo agente. */
export const linhaDeteccao = z.object({
  caminho: campo(TAMANHO_MAXIMO_CAMINHO).min(1),
  sha256: opcionalTexto(64).transform((v) => (v && SHA256.test(v.toLowerCase()) ? v.toLowerCase() : null)),
  regras: opcionalTexto(TAMANHO_MAXIMO_REGRAS),
});

export interface ItemDeteccao {
  caminho: string;
  sha256: string | null;
  regras: string;
}
