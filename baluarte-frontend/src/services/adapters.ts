import type {
  ApiToken,
  ApiTokenInput,
  ApiTokenIssued,
  ApiTokenScope,
  ApiTokenState,
  AlertDelivery,
  AlertEventType,
  AlertFiring,
  AlertFiringList,
  AlertRule,
  AlertRuleInput,
  AuditChainBreakReason,
  AuditEntry,
  AuditOrigin,
  AuditIntegrity,
  AuditListResponse,
  AccountLink,
  Asset,
  AssetInput,
  AssetRisk,
  AssetType,
  AuthUser,
  Campaign,
  CampaignAttachments,
  CampaignInput,
  CampaignMetrics,
  CampaignRecipient,
  CampaignReport,
  CampaignStatus,
  CampaignCancelReason,
  CampaignSchedule,
  CampaignScheduleUpdate,
  CampaignTemplate,
  DashboardMetrics,
  FileScan,
  FileScanListResponse,
  FunnelStage,
  MonitoringAcknowledgement,
  MonitoringAcknowledgementListResponse,
  MonitoringAcknowledgementResult,
  MonitoringNotice,
  ReceivedCampaign,
  ReceivedCampaignsResponse,
  SecondOpinion,
  SecondOpinionReason,
  SecondOpinionStatus,
  NotificationPreferences,
  RBACRole,
  RemediationStep,
  RiskTrendPoint,
  ScanReport,
  ScanConfig,
  ScanStatus,
  SecurityPolicy,
  Severity,
  SoftwareSource,
  Station,
  StationDetail,
  StationEnrollment,
  StationEnrollmentCode,
  StationEnrollmentInput,
  StationEnrollmentState,
  StationListResponse,
  StationPort,
  StationThreat,
  StationVerification,
  ThreatDetection,
  VulnerabilitySource,
  TimelineEvent,
  Training,
  TrainingOverview,
  User,
  UserInput,
  UserStatus,
  DepartmentOption,
  EligibleRecipientsResponse,
  Vulnerability,
  VulnerabilityHistoryEntry,
  VulnerabilityListResponse,
  VulnerabilityStatus,
  OriginCount,
} from '@/types';
import { isOwnRule } from '@/lib/files';
import { roleFromLabel } from '@/lib/roles';
import { RECIPIENT_STAGE_LABEL, severityFromCvss } from '@/lib/severity';

// -----------------------------------------------------------------------------
// Adapters: contrato do backend Express (campos em português, envelope
// `{ status, dados, resumo }`) <-> modelos de domínio do frontend.
// Só este arquivo conhece o formato do servidor.
// -----------------------------------------------------------------------------

// ---- Formatos brutos do backend ---------------------------------------------

export interface BackendLogin {
  token: string;
  idUsuario: string;
  email: string;
  perfil: string;
}

export interface BackendUser {
  id: string;
  nome: string;
  email: string;
  perfil: string;
  status?: string;
  criadoEm?: string;
  /** Nome do departamento (ou null quando sem departamento). */
  departamento?: string | null;
  /** `GET /me` (19/10/2026): ciência do aviso de monitoramento pendente. Aditivo. */
  cienciaAvisoPendente?: boolean;
}

export interface BackendAsset {
  id: string;
  nome: string;
  host: string;
  tipo: string;
  status: string;
  criadoEm: string;
  /** Extensão compatível do B10 (opcionais; null quando não informados). */
  ip?: string | null;
  descricao?: string | null;
  achadosAbertos?: number;
  /** Nota de risco 0–100 calculada pelo servidor na leitura (B25). */
  notaRisco?: number;
  /** Abertos por severidade, no rótulo do servidor (Crítico, Alto, Médio, Baixo). */
  abertosPorSeveridade?: Record<string, number>;
  ultimaVarredura?: { id: string; status: string; criadoEm: string; concluidoEm?: string | null } | null;
  _count?: { scans?: number };
}

export interface BackendScan {
  id: string;
  assetId: string;
  status: string;
  criadoEm: string;
  concluidoEm?: string | null;
  /** W09: instante do cancelamento (só na cancelada). */
  canceladoEm?: string | null;
  asset?: { nome: string; host: string };
  _count?: { findings?: number };
  /** B26: só nas leituras (GET /scans e /scans/:id); a resposta do POST /scans não traz. */
  progresso?: number;
  etapa?: string;
  estimativaConclusao?: string | null;
  /** W01: só nas varreduras reais (a simulada sai sem estes campos). */
  modo?: string;
  erro?: string | null;
}

export interface BackendScanConfig {
  modoReal: boolean;
  ferramentas: string[];
  hostsAutorizados: string[];
}

export function toScanConfig(raw: BackendScanConfig): ScanConfig {
  return {
    realMode: raw.modoReal === true,
    tools: Array.isArray(raw.ferramentas) ? raw.ferramentas : [],
    authorizedHosts: Array.isArray(raw.hostsAutorizados)
      ? raw.hostsAutorizados.map((h) => h.toLowerCase())
      : [],
  };
}

export interface BackendFinding {
  id: string;
  ativo: string;
  ativoNome: string;
  categoria: string;
  cvss: number;
  severidade: string;
  status: string;
  descricao: string;
  evidencia: string;
  detectadoEm: string;
  cwe?: string | null;
  cve?: string | null;
  cvssVetor?: string | null;
  /** B14: achado de estação — programa instalado e versão. Nulos nos achados do scanner. */
  programa?: string | null;
  programaVersao?: string | null;
  remediacao?: Array<{ ordem: number; titulo: string; descricao: string; esforco: string }>;
  /** Só no detalhe: a varredura e o ativo de origem. */
  origem?: {
    varreduraId: string;
    varreduraIniciadaEm: string;
    varreduraConcluidaEm?: string | null;
    ativoId: string;
  };
  /** Só no detalhe: detecção + mudanças de status do histórico do achado (B25b: tabela própria no servidor). */
  historico?: BackendFindingHistory;
  /** DT37: estação removida de onde o achado veio (null nos demais; ausente em API anterior). */
  estacaoRemovida?: { nome: string; host: string | null; removidaEm: string | null } | null;
}

export interface BackendFindingHistory {
  eventos: Array<
    | { tipo: 'DETECTADO'; quando: string; varreduraId: string; ativo: string; ativoNome: string }
    | {
        tipo: 'STATUS_ALTERADO';
        quando: string;
        de: string;
        para: string;
        autor: { id: string; nome: string } | null;
        /** Mudança do próprio sistema (sem usuário), como o fechamento automático do B36. */
        automatico?: boolean;
      }
  >;
  statusAtual: string;
  /** As mudanças registradas explicam o status atual a partir de "Aberta"? */
  completo: boolean;
}

/** `resumo` de GET /vulnerabilidades (paginada no servidor, B25). */
export interface BackendVulnerabilitySummary {
  total?: number;
  ativos?: number;
  pagina?: number;
  tamanho?: number;
  porSeveridade?: Record<string, number>;
  porStatus?: Record<string, number>;
  /** DT37: o filtro por origem (ausente em API anterior). */
  porOrigem?: BackendOriginCount;
}

/** DT37: contagem por origem (scanner, estação inscrita, estação removida). */
export interface BackendOriginCount {
  scanner: number;
  estacao: number;
  estacaoRemovida: number;
}

/** Contagem por origem do servidor, ou null se ele não mandou (nunca zeros inventados). */
export function toOriginCount(raw: BackendOriginCount | null | undefined): OriginCount | null {
  if (!raw) return null;
  const { scanner, estacao, estacaoRemovida } = raw;
  if (![scanner, estacao, estacaoRemovida].every((n) => typeof n === 'number')) return null;
  return { scanner, station: estacao, removedStation: estacaoRemovida };
}

export interface BackendAssetRisk {
  id: string;
  nome: string;
  host: string;
  notaRisco: number;
  achadosAbertos: number;
  abertosPorSeveridade: Record<string, number>;
}

export interface BackendCampaign {
  id: string;
  nome: string;
  template: string;
  status: string;
  destinatarios: number;
  /**
   * E-mails que saíram (eventos com `enviadoEm`). Opcional porque a API da VM só passa a
   * mandar depois do release de `fix/campanha-enviados`; sem o campo, cai no antigo.
   */
  enviados?: number;
  taxaClique: number;
  criadoEm: string;
  /**
   * DT39: o funil da campanha (mesma regra e mesmo formato do `GET /campanhas/:id`). Opcional
   * porque a API da VM só passa a mandar depois do release do DT39; sem ele, abertura,
   * submissão e reporte ficam desconhecidos (`null`, "—" na tela), nunca 0.
   */
  funil?: BackendFunnel;
  /** DT39: quem clicou e concluiu o treinamento (regra do detalhe). Ausente = desconhecido. */
  treinados?: number;
  /**
   * W05 (aditivo): agendamento real. Ausentes numa API anterior ao W05; nulos na campanha
   * enviada na criação.
   */
  agendadaPara?: string | null;
  disparadaEm?: string | null;
  atrasoDisparoSegundos?: number | null;
  canceladaEm?: string | null;
  motivoCancelamento?: string | null;
}

export interface BackendFunnel {
  enviados: { valor: number; pct: number };
  abertos: { valor: number; pct: number };
  clicados: { valor: number; pct: number };
  submeteram: { valor: number; pct: number };
  reportaram: { valor: number; pct: number };
}

export interface BackendCampaignReport {
  id: string;
  nome: string;
  template: string;
  status: string;
  criadoEm: string;
  destinatarios: number;
  /**
   * W05 (aditivo): agendamento real. Ausentes numa API anterior ao W05; nulos na campanha
   * enviada na criação.
   */
  agendadaPara?: string | null;
  disparadaEm?: string | null;
  atrasoDisparoSegundos?: number | null;
  canceladaEm?: string | null;
  motivoCancelamento?: string | null;
  funil: BackendFunnel;
  treinamentos: Array<{
    destinatario: string;
    /** Departamento atual do destinatário ("Sem departamento" quando não há). */
    departamento?: string;
    concluido: boolean;
    /** Id do evento de campanha: é o `:token` de /treinamentos/:token. */
    token?: string;
    concluidoEm?: string | null;
    /** Quando reportou o e-mail simulado (também quem clicou pode reportar). */
    reportouEm?: string | null;
    /** Melhorias #6: aberturas do link do e-mail (a API nunca expõe IP nem user-agent). */
    aberturas?: number;
    possivelRepasse?: boolean;
  }>;
  /** Melhorias #6: total de aberturas do link e destinatários com mais de uma abertura. */
  resumo?: { aberturas: number; possiveisRepasses: number };
  /** Quem reportou o e-mail simulado pelo rodapé, em ordem de reporte (clicando ou não). */
  reportes?: Array<{
    destinatario: string;
    departamento?: string;
    reportouEm: string;
    clicou: boolean;
  }>;
  porDepartamento?: Array<{
    departamento: string;
    destinatarios: number;
    clicados: number;
    taxaClique: number;
  }>;
  /** B23: anexos suspeitos enviados pelos destinatários, com os vereditos. */
  anexos?: BackendCampaignAttachments;
}

/**
 * GET /dashboard. Para o Colaborador (RN-006, B10) os KPIs técnicos e a distribuição vêm
 * `null`; a resiliência vem `null` quando nada foi enviado (não medido).
 */
export interface BackendDashboard {
  kpis: {
    vulnerabilidadesAbertas: number | null;
    /** Já inclui os arquivos maliciosos (B17). */
    criticas: number | null;
    resilienciaPhishing: number | null;
    /** Risco humano 0–100 calculado no servidor (clique e submissão, todas as campanhas); null sem envio. */
    riscoHumano?: number | null;
    ativosMonitorados: number | null;
    /** Arquivos distintos com ameaça nos últimos 30 dias (B17); null para o Colaborador, ausente em backend anterior. */
    arquivosMaliciosos?: number | null;
    /** Índice de risco técnico 0–100 calculado no servidor (B25b); null para o Colaborador. */
    indiceRiscoTecnico?: number | null;
    /** Pessoas distintas que concluíram o treinamento (regra do /treinamentos/consolidado); null para o Colaborador. */
    colaboradoresTreinados?: number | null;
  };
  distribuicaoSeveridade: Record<string, number> | null;
  /** DT37: abertas por origem; null para o Colaborador, ausente em API anterior. */
  vulnerabilidadesPorOrigem?: BackendOriginCount | null;
  /** Últimos 30 dias, do mais antigo a hoje (B25b); null para o Colaborador. */
  evolucaoRisco?: BackendRiskTrendPoint[] | null;
  vulnerabilidadesRecentes: BackendFinding[];
  /** Ausente em API anterior ao B25; vazio para o Colaborador. */
  ativosMaiorRisco?: BackendAssetRisk[];
  alertas: Array<{ id: string; severidade: string; texto: string; cvss: number; quando: string }>;
  campanhas: BackendCampaign[];
  funil: BackendFunnel | null;
  campanhaAtiva: string | null;
}

export interface BackendRiskTrendPoint {
  data: string;
  critico: number;
  alto: number;
  medio: number;
  baixo: number;
  arquivosMaliciosos: number;
  ativos: number;
  indice: number;
}

export interface BackendTraining {
  tipoAtaque: string;
  titulo: string;
  codigoModulo: string;
  duracaoMin: number;
  progresso: number;
  campanha: string | null;
  sinaisAlerta: string[];
  boasPraticas: string[];
  template?: string;
  idCampanha?: string | null;
  concluidoEm?: string | null;
}

export interface BackendNotificationPreferences {
  alertasEmail: boolean;
  somenteCriticas: boolean;
  resumoSemanal: boolean;
  relatoriosCampanha: boolean;
  atualizadoEm?: string;
}

export interface BackendSecurityPolicy {
  politicaSenha: {
    comprimentoMinimo: number;
    exigirMaiusculaMinuscula: boolean;
    exigirNumeroEspecial: boolean;
  };
  sessao: {
    algoritmoToken: string;
    expiracaoMinutos: number;
    sessaoMaximaHoras: number;
    limiteTentativasLogin: number;
    doisFatores: boolean;
  };
  auditoria: { registraAcoes: boolean; logImutavel: boolean; retencaoMeses: number | null };
}

// ---- Mapas de valores -------------------------------------------------------

const SEVERITY_FROM_LABEL: Record<string, Severity> = {
  crítico: 'critical',
  critico: 'critical',
  alto: 'high',
  médio: 'medium',
  medio: 'medium',
  baixo: 'low',
  informativo: 'info',
};

const VULN_STATUS_FROM_LABEL: Record<string, VulnerabilityStatus> = {
  aberta: 'open',
  'em revisão': 'in_review',
  'em revisao': 'in_review',
  'em remediação': 'remediating',
  'em remediacao': 'remediating',
  resolvida: 'resolved',
  'risco aceito': 'accepted',
};

/**
 * Severidade no rótulo do backend (filtro do relatório em PDF). "Informativo" não existe no
 * servidor: a nota CVSS de todo achado cai numa das quatro faixas.
 */
export const SEVERITY_TO_LABEL: Partial<Record<Severity, string>> = {
  critical: 'Crítico',
  high: 'Alto',
  medium: 'Médio',
  low: 'Baixo',
};

export const VULN_STATUS_TO_LABEL: Record<VulnerabilityStatus, string> = {
  open: 'Aberta',
  in_review: 'Em revisão',
  remediating: 'Em remediação',
  resolved: 'Resolvida',
  accepted: 'Risco aceito',
};

const CAMPAIGN_STATUS_FROM_LABEL: Record<string, CampaignStatus> = {
  agendada: 'scheduled',
  ativa: 'active',
  encerrada: 'completed',
  cancelada: 'cancelled',
  rascunho: 'draft',
};

const TEMPLATE_FROM_LABEL: Record<string, CampaignTemplate> = {
  urgencia: 'urgency',
  autoridade: 'authority',
  curiosidade: 'curiosity',
};

export const TEMPLATE_TO_LABEL: Record<CampaignTemplate, string> = {
  urgency: 'urgencia',
  authority: 'autoridade',
  curiosity: 'curiosidade',
};

const ASSET_TYPE_FROM_LABEL: Record<string, AssetType> = {
  servidor: 'server',
  aplicacao: 'application',
  aplicação: 'application',
  rede: 'network',
  'banco de dados': 'database',
  // Criado só pela inscrição do agente osquery (B07).
  'estação de trabalho': 'workstation',
  'estacao de trabalho': 'workstation',
};

export const ASSET_TYPE_TO_LABEL: Record<AssetType, string> = {
  server: 'Servidor',
  application: 'Aplicacao',
  network: 'Rede',
  database: 'Banco de Dados',
  workstation: 'Estação de trabalho',
};

export const ROLE_TO_LABEL: Record<RBACRole, string> = {
  admin: 'Administrador',
  analyst: 'Analista',
  collaborator: 'Colaborador',
};

const USER_STATUS_FROM_LABEL: Record<string, UserStatus> = {
  ativo: 'active',
  inativo: 'inactive',
  pendente: 'pending',
};

const SCAN_STATUS_FROM_LABEL: Record<string, ScanStatus> = {
  em_fila: 'queued',
  em_andamento: 'running',
  concluida: 'completed',
  cancelada: 'cancelled',
  falhou: 'failed',
};

function norm(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function severityFromLabel(label: string | null | undefined, cvss?: number): Severity {
  return SEVERITY_FROM_LABEL[norm(label)] ?? (typeof cvss === 'number' ? severityFromCvss(cvss) : 'info');
}

function owaspParts(categoria: string): { owaspId: string; owaspCategory: string } {
  const match = categoria.match(/^(A\d{2}:\d{4})\s*[-–]\s*(.+)$/);
  if (match) return { owaspId: match[1]!, owaspCategory: match[2]!.trim() };
  return { owaspId: 'OWASP', owaspCategory: categoria };
}

const EFFORT_FROM_LABEL: Record<string, RemediationStep['effort']> = {
  baixo: 'low',
  medio: 'medium',
  alto: 'high',
};

function emptySeverityMap(): Record<Severity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
}

/** Contagem por rótulo do servidor (Crítico, Alto…) → mapa por severidade do domínio. */
function severityMapFrom(raw: Record<string, number> | undefined): Record<Severity, number> {
  const map = emptySeverityMap();
  for (const [label, count] of Object.entries(raw ?? {})) {
    if (typeof count === 'number') map[severityFromLabel(label)] += count;
  }
  return map;
}

function vulnStatusFromLabel(label: string | null | undefined): VulnerabilityStatus {
  return VULN_STATUS_FROM_LABEL[norm(label)] ?? 'open';
}

// ---- Backend -> domínio -----------------------------------------------------

export function toAuthUser(raw: BackendUser): AuthUser {
  return {
    id: raw.id,
    name: raw.nome,
    email: raw.email,
    role: roleFromLabel(raw.perfil),
    // Campo ausente (API anterior) fica `null`: desconhecido, e não "nada pendente".
    noticePending: typeof raw.cienciaAvisoPendente === 'boolean' ? raw.cienciaAvisoPendente : null,
  };
}

export function toAuthUserFromLogin(raw: BackendLogin): AuthUser {
  return {
    id: raw.idUsuario,
    email: raw.email,
    name: raw.email.split('@')[0] ?? raw.email,
    role: roleFromLabel(raw.perfil),
  };
}

export function toUser(raw: BackendUser): User {
  return {
    id: raw.id,
    name: raw.nome,
    email: raw.email,
    role: roleFromLabel(raw.perfil),
    status: USER_STATUS_FROM_LABEL[norm(raw.status)] ?? 'active',
    department: raw.departamento ?? undefined,
    createdAt: raw.criadoEm ?? new Date(0).toISOString(),
    lastLoginAt: null,
  };
}

export function toAsset(raw: BackendAsset): Asset {
  return {
    id: raw.id,
    name: raw.nome,
    type: ASSET_TYPE_FROM_LABEL[norm(raw.tipo)] ?? 'server',
    host: raw.host,
    // O IP informado no cadastro; sem ele, o host quando o próprio host é um IPv4.
    ip: raw.ip ?? (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw.host) ? raw.host : null),
    description: raw.descricao ?? null,
    status: norm(raw.status) === 'inativo' ? 'inactive' : 'active',
    createdAt: raw.criadoEm,
    // A API passou a devolver os dois; a tela não precisa mais derivar de outras listas.
    lastScanAt: raw.ultimaVarredura?.concluidoEm ?? raw.ultimaVarredura?.criadoEm ?? null,
    openFindings: raw.achadosAbertos ?? 0,
    ...(typeof raw.notaRisco === 'number' ? { riskScore: raw.notaRisco } : {}),
    ...(raw.abertosPorSeveridade ? { openBySeverity: severityMapFrom(raw.abertosPorSeveridade) } : {}),
  };
}

export function toAssetRisk(raw: BackendAssetRisk): AssetRisk {
  return {
    id: raw.id,
    name: raw.nome,
    host: raw.host,
    riskScore: raw.notaRisco,
    openFindings: raw.achadosAbertos,
    openBySeverity: severityMapFrom(raw.abertosPorSeveridade),
  };
}

/** Etapa quando o servidor não informou (ex.: resposta do POST /scans): sai do status. */
const SCAN_STAGE_FALLBACK: Record<ScanStatus, string> = {
  queued: 'Na fila',
  running: 'Em andamento',
  completed: 'Concluída',
  cancelled: 'Cancelada',
  failed: 'Falhou',
};

export function toScan(raw: BackendScan): ScanReport {
  const started = new Date(raw.criadoEm).getTime();
  const finished = raw.concluidoEm ? new Date(raw.concluidoEm).getTime() : null;
  const status = SCAN_STATUS_FROM_LABEL[norm(raw.status)] ?? 'queued';
  const progress =
    typeof raw.progresso === 'number' && Number.isFinite(raw.progresso)
      ? Math.max(0, Math.min(100, Math.round(raw.progresso)))
      : status === 'completed'
        ? 100
        : 0;
  return {
    id: raw.id,
    assetId: raw.assetId,
    assetName: raw.asset?.nome ?? raw.assetId,
    assetHost: raw.asset?.host ?? '',
    status,
    scanner: norm(raw.modo) === 'real' ? 'OWASP ZAP + Nuclei' : 'Baluarte OWASP Engine',
    mode: norm(raw.modo) === 'real' ? 'real' : 'simulated',
    error: raw.erro ?? null,
    startedAt: raw.criadoEm,
    finishedAt: raw.concluidoEm ?? null,
    cancelledAt: raw.canceladoEm ?? null,
    durationSec: finished ? Math.max(0, Math.round((finished - started) / 1000)) : null,
    findingsCount: raw._count?.findings ?? 0,
    findingsBySeverity: emptySeverityMap(),
    progress,
    stage: raw.etapa || SCAN_STAGE_FALLBACK[status],
    // Cancelada (W09) não tem conclusão: o servidor manda ali o instante em que parou.
    estimatedCompletionAt:
      status === 'cancelled' ? null : (raw.estimativaConclusao ?? raw.concluidoEm ?? null),
  };
}

/**
 * Histórico só com fatos que o servidor sustenta (B25/B25b): a detecção (data e varredura que
 * geraram o achado) e as mudanças de status gravadas no histórico do achado. Nada é deduzido: sem `historico` (lista, API antiga) fica só a detecção.
 */
function toHistory(raw: BackendFinding): VulnerabilityHistoryEntry[] {
  const detected = raw.historico?.eventos.find((e) => e.tipo === 'DETECTADO');
  const entries: VulnerabilityHistoryEntry[] = [
    {
      id: `${raw.id}-detectado`,
      at: detected?.quando ?? raw.detectadoEm,
      action: 'detected',
      note: `Varredura do ativo ${raw.ativoNome} (${raw.ativo}).`,
    },
  ];
  (raw.historico?.eventos ?? []).forEach((e, i) => {
    if (e.tipo !== 'STATUS_ALTERADO') return;
    entries.push({
      id: `${raw.id}-status-${i}`,
      at: e.quando,
      action: 'status_changed',
      from: vulnStatusFromLabel(e.de),
      to: vulnStatusFromLabel(e.para),
      // Sem usuário: do sistema ("pelo Baluarte") ou de conta excluída. Quem diz é o servidor.
      actor: e.automatico ? 'Baluarte (automático)' : (e.autor?.nome ?? 'Usuário removido'),
    });
  });
  return entries;
}

export function toVulnerability(raw: BackendFinding): Vulnerability {
  const { owaspId, owaspCategory } = owaspParts(raw.categoria);
  const severity = severityFromLabel(raw.severidade, raw.cvss);
  const status = vulnStatusFromLabel(raw.status);
  const history = toHistory(raw);
  return {
    id: raw.id,
    title: raw.descricao,
    cve: raw.cve ?? null,
    cwe: raw.cwe ?? null,
    owaspId,
    owaspCategory,
    cvss: { version: '3.1', vector: raw.cvssVetor ?? '', base: raw.cvss },
    severity,
    status,
    assetId: raw.ativo,
    assetName: raw.ativoNome,
    assetHost: raw.ativo,
    // DT33: o componente afetado é o PROGRAMA que o servidor mandou (achado de estação, B14),
    // nunca a categoria OWASP. Preencher com a categoria enchia o campo "Componente afetado"
    // com "Vulnerable and Outdated Components" — um valor plausível e errado, que no mock
    // aparecia como "log4j-core" e por isso parecia certo na demonstração.
    affectedComponent: raw.programa ?? null,
    affectedVersion: raw.programaVersao ?? null,
    fixedVersion: null,
    artifactHash: null,
    description: raw.descricao,
    evidence: [
      {
        id: `${raw.id}-ev`,
        kind: 'log',
        label: 'Evidência coletada pelo scanner',
        content: raw.evidencia,
        capturedAt: raw.detectadoEm,
      },
    ],
    remediation: (raw.remediacao ?? []).map((p) => ({
      order: p.ordem,
      title: p.titulo,
      description: p.descricao,
      effort: EFFORT_FROM_LABEL[norm(p.esforco)] ?? 'medium',
    })),
    references: [],
    detectedAt: raw.detectadoEm,
    // Última mudança registrada (ou a detecção): o servidor não guarda "atualizado em".
    updatedAt: history[history.length - 1]!.at,
    history,
    removedStation: raw.estacaoRemovida
      ? {
          name: raw.estacaoRemovida.nome,
          host: raw.estacaoRemovida.host ?? null,
          removedAt: raw.estacaoRemovida.removidaEm ?? null,
        }
      : null,
    ...(raw.historico ? { historyComplete: raw.historico.completo } : {}),
    ...(raw.origem
      ? {
          origin: {
            scanId: raw.origem.varreduraId,
            scanStartedAt: raw.origem.varreduraIniciadaEm,
            assetId: raw.origem.ativoId,
          },
        }
      : {}),
  };
}

/** Página de GET /vulnerabilidades (`dados` + `resumo` do filtro inteiro). */
export function toVulnerabilityList(
  dados: BackendFinding[],
  resumo: BackendVulnerabilitySummary | undefined,
  fallback: { page: number; pageSize: number },
): VulnerabilityListResponse {
  const items = (dados ?? []).map(toVulnerability);
  const byStatus: Record<VulnerabilityStatus, number> = {
    open: 0,
    in_review: 0,
    remediating: 0,
    resolved: 0,
    accepted: 0,
  };
  for (const [label, count] of Object.entries(resumo?.porStatus ?? {})) {
    if (typeof count === 'number') byStatus[vulnStatusFromLabel(label)] += count;
  }
  return {
    items,
    summary: {
      total: typeof resumo?.total === 'number' ? resumo.total : items.length,
      bySeverity: severityMapFrom(resumo?.porSeveridade),
      byStatus,
      assets: typeof resumo?.ativos === 'number' ? resumo.ativos : new Set(items.map((v) => v.assetId)).size,
      byOrigin: toOriginCount(resumo?.porOrigem),
    },
    page: typeof resumo?.pagina === 'number' ? resumo.pagina : fallback.page,
    pageSize: typeof resumo?.tamanho === 'number' ? resumo.tamanho : fallback.pageSize,
  };
}

// Sem default para `trained` (DT39): quem não sabe quantos treinaram passa `null`, que a tela
// mostra como "—". Um 0 padrão virava "0%" e parecia medição.
function metricsFromFunnel(
  recipients: number,
  funnel: BackendFunnel | null,
  trained: number | null,
): CampaignMetrics & { opened: number; openRate: number } {
  const sent = funnel?.enviados.valor ?? 0;
  const clicked = funnel?.clicados.valor ?? 0;
  const pct = (n: number) => (sent > 0 ? Math.round((n / sent) * 100) : 0);
  const opened = funnel?.abertos.valor ?? 0;
  const submitted = funnel?.submeteram.valor ?? 0;
  const reported = funnel?.reportaram.valor ?? 0;
  return {
    recipients,
    sent,
    opened,
    clicked,
    submitted,
    reported,
    trained,
    openRate: pct(opened),
    clickRate: pct(clicked),
    submitRate: pct(submitted),
    reportRate: pct(reported),
    trainedRate: trained === null ? null : clicked > 0 ? Math.round((trained / clicked) * 100) : 0,
  };
}

/** Soma das contagens, ou `null` se alguma for desconhecida (somar só as conhecidas subestimaria). */
function sumIfAllKnown(values: Array<number | null>): number | null {
  return values.every((v): v is number => v !== null) ? values.reduce((a, v) => a + v, 0) : null;
}

/** Contagem do servidor ou `null` quando a API não mandou o campo (nunca 0 por omissão). */
function countOrUnknown(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const CANCEL_REASON_FROM_API: Record<string, CampaignCancelReason> = {
  MANUAL: 'manual',
  SEM_DESTINATARIOS_ELEGIVEIS: 'no_eligible_recipients',
  CONFIRMACAO_ENVIO_EM_MASSA: 'mass_send_confirmation',
};

type BackendScheduleFields = Pick<
  BackendCampaign,
  'agendadaPara' | 'disparadaEm' | 'atrasoDisparoSegundos' | 'canceladaEm' | 'motivoCancelamento'
>;

/** W05: agendamento do servidor; `null` sem `agendadaPara` (enviada na criação ou API antiga). */
export function toCampaignSchedule(raw: BackendScheduleFields): CampaignSchedule | null {
  if (!raw.agendadaPara) return null;
  const dispatchedAt = raw.disparadaEm ?? null;
  const cancelledAt = raw.canceladaEm ?? null;
  return {
    at: raw.agendadaPara,
    dispatchedAt,
    delaySeconds: raw.atrasoDisparoSegundos ?? null,
    cancelledAt,
    cancelReason: raw.motivoCancelamento
      ? (CANCEL_REASON_FROM_API[raw.motivoCancelamento] ?? 'manual')
      : null,
    pending: !dispatchedAt && !cancelledAt,
  };
}

export function toCampaign(raw: BackendCampaign): Campaign {
  const status = CAMPAIGN_STATUS_FROM_LABEL[norm(raw.status)] ?? 'scheduled';
  // Quantos e-mails saíram é um dado do servidor (`enviados`), não uma dedução do status: a
  // API nunca tira uma campanha de AGENDADA, então derivar daqui zerava o alcance de toda
  // campanha criada pela plataforma, mesmo com o e-mail já enviado a todos. Sem o campo
  // (API antiga), mantém a conta de antes — erra igual, nunca mais.
  const sent = raw.enviados ?? (status === 'scheduled' || status === 'draft' ? 0 : raw.destinatarios);
  const clicked = Math.round((raw.taxaClique / 100) * sent);
  const schedule = toCampaignSchedule(raw);
  return {
    id: raw.id,
    name: raw.nome,
    template: TEMPLATE_FROM_LABEL[norm(raw.template)] ?? 'urgency',
    targetGroup: 'Colaboradores internos',
    status,
    // W05: a data marcada; sem agendamento, a campanha saiu na criação.
    scheduledAt: schedule?.at ?? raw.criadoEm,
    startedAt: schedule ? schedule.dispatchedAt : sent > 0 ? raw.criadoEm : null,
    endedAt: status === 'completed' ? raw.criadoEm : null,
    createdBy: '—',
    createdAt: raw.criadoEm,
    trainingId: null,
    metrics: listMetrics(raw, sent, clicked),
    schedule,
  };
}

/**
 * Métricas do item da lista (DT39). Com `funil`/`treinados` (API desde o DT39), os números são os
 * do servidor, com a mesma regra do relatório da campanha. Sem eles (API antiga), abertura e
 * treinamento são desconhecidos: `null`, que a tela mostra como "—" — nunca 0, que afirmaria
 * "ninguém abriu/treinou" sobre uma campanha que pode ter sido aberta por todos. Submissão e
 * reporte não aparecem na lista; sem funil ficam 0, como antes.
 */
function listMetrics(raw: BackendCampaign, sent: number, clicked: number): CampaignMetrics {
  const trained = countOrUnknown(raw.treinados);
  if (raw.funil) {
    // O funil do servidor é a fonte: enviados, cliques e taxas fecham com o relatório da campanha.
    return metricsFromFunnel(raw.destinatarios, raw.funil, trained);
  }
  return {
    recipients: raw.destinatarios,
    sent,
    opened: null,
    clicked,
    submitted: 0,
    reported: 0,
    trained,
    openRate: null,
    clickRate: raw.taxaClique,
    submitRate: 0,
    reportRate: 0,
    trainedRate: trained === null ? null : clicked > 0 ? Math.round((trained / clicked) * 100) : 0,
  };
}

export function toCampaignReport(raw: BackendCampaignReport): CampaignReport {
  const status = CAMPAIGN_STATUS_FROM_LABEL[norm(raw.status)] ?? 'scheduled';
  const trained = raw.treinamentos.filter((t) => t.concluido).length;
  const metrics = metricsFromFunnel(raw.destinatarios, raw.funil, trained);
  const schedule = toCampaignSchedule(raw);
  const campaign: Campaign = {
    id: raw.id,
    name: raw.nome,
    template: TEMPLATE_FROM_LABEL[norm(raw.template)] ?? 'urgency',
    targetGroup: 'Colaboradores internos',
    status,
    scheduledAt: schedule?.at ?? raw.criadoEm,
    startedAt: schedule ? schedule.dispatchedAt : metrics.sent > 0 ? raw.criadoEm : null,
    endedAt: status === 'completed' ? raw.criadoEm : null,
    createdBy: '—',
    createdAt: raw.criadoEm,
    trainingId: null,
    metrics,
    schedule,
  };
  const recipients: CampaignRecipient[] = raw.treinamentos.map((t, i) => ({
    id: t.token ?? `${raw.id}-r${i}`,
    campaignId: raw.id,
    name: t.destinatario.split('@')[0] ?? t.destinatario,
    email: t.destinatario,
    department: t.departamento ?? 'Sem departamento',
    sentAt: raw.criadoEm,
    openedAt: raw.criadoEm,
    clickedAt: raw.criadoEm,
    submittedAt: null,
    reportedAt: t.reportouEm ?? null,
    trainingCompleted: t.concluido,
    // O treinamento pós-clique é acessado pelo id do evento (token) de cada destinatário.
    trainingId: t.token ?? null,
    linkOpens: t.aberturas ?? 0,
    possibleForwarding: t.possivelRepasse ?? false,
  }));
  // Quem reportou sem clicar não está em `treinamentos`: entra como linha própria.
  const clicaram = new Set(raw.treinamentos.map((t) => t.destinatario.toLowerCase()));
  (raw.reportes ?? [])
    .filter((r) => !clicaram.has(r.destinatario.toLowerCase()))
    .forEach((r, i) =>
      recipients.push({
        id: `${raw.id}-rep${i}`,
        campaignId: raw.id,
        name: r.destinatario.split('@')[0] ?? r.destinatario,
        email: r.destinatario,
        department: r.departamento ?? 'Sem departamento',
        sentAt: raw.criadoEm,
        openedAt: r.reportouEm,
        clickedAt: null,
        submittedAt: null,
        reportedAt: r.reportouEm,
        trainingCompleted: false,
        trainingId: null,
        // Reportou sem abrir o link: nenhuma abertura.
        linkOpens: 0,
        possibleForwarding: false,
      }),
    );
  const funnel: FunnelStage[] = [
    { key: 'sent', label: RECIPIENT_STAGE_LABEL.sent, value: metrics.sent, pct: metrics.sent > 0 ? 100 : 0 },
    { key: 'opened', label: RECIPIENT_STAGE_LABEL.opened, value: metrics.opened, pct: metrics.openRate },
    { key: 'clicked', label: RECIPIENT_STAGE_LABEL.clicked, value: metrics.clicked, pct: metrics.clickRate },
    {
      key: 'submitted',
      label: RECIPIENT_STAGE_LABEL.submitted,
      value: metrics.submitted,
      pct: metrics.submitRate,
    },
    {
      key: 'reported',
      label: RECIPIENT_STAGE_LABEL.reported,
      value: metrics.reported,
      pct: metrics.reportRate,
    },
  ];
  return {
    campaign,
    recipients,
    funnel,
    timeline: [
      ...(raw.reportes ?? []).map((r, i): CampaignReport['timeline'][number] => ({
        id: `${raw.id}-reported-${i}`,
        at: r.reportouEm,
        kind: 'reported',
        description: `${r.destinatario} reportou o e-mail suspeito.`,
      })),
      {
        id: `${raw.id}-scheduled`,
        at: raw.criadoEm,
        kind: 'scheduled' as const,
        description: `Campanha "${raw.nome}" criada.`,
      },
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()),
    byDepartment: (raw.porDepartamento ?? []).map((d) => ({
      department: d.departamento,
      recipients: d.destinatarios,
      clicked: d.clicados,
      clickRate: d.taxaClique,
    })),
    attachments: toCampaignAttachments(raw.anexos),
    linkOpens: { total: raw.resumo?.aberturas ?? 0, possibleForwardings: raw.resumo?.possiveisRepasses ?? 0 },
  };
}

/** Ponto da evolução do risco (B25b): só renomeia; os números (inclusive o índice) são do servidor. */
export function toRiskTrendPoint(raw: BackendRiskTrendPoint): RiskTrendPoint {
  return {
    date: raw.data,
    critical: raw.critico,
    high: raw.alto,
    medium: raw.medio,
    low: raw.baixo,
    maliciousFiles: raw.arquivosMaliciosos,
    assets: raw.ativos,
    index: raw.indice,
  };
}

export function toDashboard(raw: BackendDashboard, scans: ScanReport[] = []): DashboardMetrics {
  // Colaborador (RN-006, B10): a API não manda a parte técnica nem as campanhas; só a resiliência.
  const technical = raw.distribuicaoSeveridade !== null && raw.kpis.vulnerabilidadesAbertas !== null;
  let severityDistribution: Record<Severity, number> | null = null;
  if (raw.distribuicaoSeveridade !== null) {
    const distribution = emptySeverityMap();
    for (const [label, count] of Object.entries(raw.distribuicaoSeveridade)) {
      distribution[severityFromLabel(label)] += count;
    }
    severityDistribution = distribution;
  }
  // B25b: o índice de risco técnico vem pronto do servidor (pesos únicos no backend); sem fórmula aqui.
  const technicalRisk = technical ? countOrNull(raw.kpis.indiceRiscoTecnico) : null;
  const riskTrend =
    technical && Array.isArray(raw.evolucaoRisco) ? raw.evolucaoRisco.map(toRiskTrendPoint) : null;
  const campaigns = raw.campanhas.map(toCampaign);
  // Sem envios o índice é NÃO MEDIDO (null), nunca 0 % / risco humano 100 %. A API manda null
  // nesse caso; para o operador, a soma dos envios das campanhas confirma (backend anterior mandava 0).
  const totalSent = campaigns.reduce((sum, c) => sum + c.metrics.sent, 0);
  const phishingResilience =
    raw.kpis.resilienciaPhishing === null || (technical && totalSent === 0)
      ? null
      : raw.kpis.resilienciaPhishing;
  // Vem pronto do servidor (pesos únicos PESO_RISCO_HUMANO do backend: clique e submissão); a tela
  // não tem fórmula. Não medido (sem envio, ou backend anterior sem o campo) aparece como 0.
  const humanRisk =
    phishingResilience === null ? 0 : Math.min(100, Math.round(countOrNull(raw.kpis.riscoHumano) ?? 0));
  const timeline: TimelineEvent[] = raw.alertas.map((a) => ({
    id: a.id,
    at: a.quando,
    kind: 'finding',
    severity: severityFromLabel(a.severidade, a.cvss),
    title: a.texto,
    description: `CVSS ${a.cvss.toFixed(1)}`,
    href: `/vulnerabilities/${a.id}`,
  }));
  return {
    technicalRisk,
    riskTrend,
    humanRisk,
    kpis: {
      openVulnerabilities: raw.kpis.vulnerabilidadesAbertas,
      criticalVulnerabilities: raw.kpis.criticas,
      maliciousFiles: technical ? (countOrNull(raw.kpis.arquivosMaliciosos) ?? 0) : null,
      phishingResilience,
      monitoredAssets: raw.kpis.ativosMonitorados,
      // Contagens de campanha só existem para quem recebe as campanhas (operadores).
      activeCampaigns: technical ? campaigns.filter((c) => c.status === 'active').length : null,
      // Vem pronto do servidor (pessoas distintas). Backend anterior sem o campo: soma as
      // conclusões das campanhas só se todas trouxerem `treinados` (DT39); senão, desconhecido.
      trainedCollaborators: technical
        ? (countOrNull(raw.kpis.colaboradoresTreinados) ??
          sumIfAllKnown(campaigns.map((c) => c.metrics.trained)))
        : null,
    },
    severityDistribution,
    openByOrigin: technical ? toOriginCount(raw.vulnerabilidadesPorOrigem) : null,
    recentFindings: raw.vulnerabilidadesRecentes.map(toVulnerability),
    topRiskAssets: (raw.ativosMaiorRisco ?? []).map(toAssetRisk),
    recentCampaigns: campaigns.slice(0, 4),
    recentScans: scans.slice(0, 3),
    timeline,
    // O backend atual só expõe treinamento por token de evento de campanha.
    pendingTraining: null,
    generatedAt: new Date().toISOString(),
  };
}

export function toTraining(id: string, raw: BackendTraining): Training {
  return {
    id,
    campaignId: raw.idCampanha ?? null,
    moduleCode: raw.codigoModulo,
    title: raw.titulo,
    attackType: raw.tipoAtaque,
    durationMin: raw.duracaoMin,
    progress: raw.progresso,
    completed: raw.progresso >= 100,
    completedAt: raw.concluidoEm ?? null,
    summary: raw.campanha
      ? `Treinamento contextual da campanha "${raw.campanha}".`
      : 'Treinamento de conscientização.',
    sections: [
      {
        heading: 'O que aconteceu',
        body: 'Você interagiu com uma simulação de phishing controlada. Nenhum dado real foi comprometido — este módulo mostra como reconhecer a próxima tentativa.',
      },
    ],
    warningSigns: raw.sinaisAlerta,
    bestPractices: raw.boasPraticas,
  };
}

export function toSecurityPolicy(raw: BackendSecurityPolicy): SecurityPolicy {
  return {
    passwordMinLength: raw.politicaSenha.comprimentoMinimo,
    requireMixedCase: raw.politicaSenha.exigirMaiusculaMinuscula,
    requireNumberAndSymbol: raw.politicaSenha.exigirNumeroEspecial,
    tokenAlgorithm: raw.sessao.algoritmoToken,
    sessionExpirationMinutes: raw.sessao.expiracaoMinutos,
    sessionMaxHours: raw.sessao.sessaoMaximaHoras,
    loginAttemptLimit: raw.sessao.limiteTentativasLogin,
    twoFactorEnabled: raw.sessao.doisFatores,
    auditRegistersActions: raw.auditoria.registraAcoes,
    auditLogImmutable: raw.auditoria.logImutavel,
    auditRetentionMonths: raw.auditoria.retencaoMeses ?? null,
  };
}

export interface BackendAccountLink {
  tipo: string;
  nome: string;
  email: string;
  expiraEm: string;
}

export function toAccountLink(raw: BackendAccountLink): AccountLink {
  return {
    kind: String(raw.tipo).toUpperCase() === 'CONVITE' ? 'invite' : 'reset',
    name: raw.nome,
    email: raw.email,
    expiresAt: raw.expiraEm,
  };
}

export interface BackendTrainingOverview {
  campanhas: number;
  conclusoes: number;
  cliques: number;
  pendentesAposClique: number;
  conclusoesNominais: number;
  colaboradores: Array<{
    nome: string;
    email: string;
    departamento: string;
    campanhas: Array<{ id: string; nome: string }>;
  }>;
  porDepartamento: Array<{ departamento: string; conclusoes: number }>;
}

export function toTrainingOverview(raw: BackendTrainingOverview): TrainingOverview {
  return {
    campaigns: raw.campanhas,
    completions: raw.conclusoes,
    clicked: raw.cliques,
    pendingAfterClick: raw.pendentesAposClique,
    namedCompletions: raw.conclusoesNominais,
    people: raw.colaboradores.map((c) => ({
      name: c.nome,
      email: c.email,
      department: c.departamento,
      campaigns: c.campanhas.map((x) => ({ id: x.id, name: x.nome })),
    })),
    byDepartment: raw.porDepartamento.map((d) => ({
      department: d.departamento,
      completions: d.conclusoes,
    })),
  };
}

// ---- Alertas automáticos (W04, US-013) --------------------------------------

export type BackendAlertEventType = 'CVSS_MINIMO' | 'TAXA_CLIQUE' | 'ARQUIVO_MALICIOSO' | 'ESTACAO_OFFLINE';

export interface BackendAlertRule {
  id: string;
  nome: string;
  tipoEvento: BackendAlertEventType;
  limiar: number | null;
  canal: string;
  ativo: boolean;
  criadoEm: string;
  disparos: number;
  ultimoDisparoEm: string | null;
}

export interface BackendAlertFiring {
  id: string;
  regraId: string;
  nomeAlerta: string;
  tipoEvento: BackendAlertEventType;
  titulo: string;
  link: string;
  criadoEm: string;
  lido: boolean;
  envio: 'PENDENTE' | 'ENVIADO' | 'FALHOU' | 'DISPENSADO';
}

const ALERT_EVENT_FROM_BACKEND: Record<BackendAlertEventType, AlertEventType> = {
  CVSS_MINIMO: 'cvss',
  TAXA_CLIQUE: 'clickRate',
  ARQUIVO_MALICIOSO: 'maliciousFile',
  ESTACAO_OFFLINE: 'stationOffline',
};

export const ALERT_EVENT_TO_BACKEND: Record<AlertEventType, BackendAlertEventType> = {
  cvss: 'CVSS_MINIMO',
  clickRate: 'TAXA_CLIQUE',
  maliciousFile: 'ARQUIVO_MALICIOSO',
  stationOffline: 'ESTACAO_OFFLINE',
};

const ALERT_DELIVERY_FROM_BACKEND: Record<BackendAlertFiring['envio'], AlertDelivery> = {
  PENDENTE: 'pending',
  ENVIADO: 'sent',
  FALHOU: 'failed',
  DISPENSADO: 'skipped',
};

export function toAlertRule(raw: BackendAlertRule): AlertRule {
  return {
    id: raw.id,
    name: raw.nome,
    eventType: ALERT_EVENT_FROM_BACKEND[raw.tipoEvento],
    threshold: raw.limiar,
    channel: 'email',
    active: raw.ativo,
    createdAt: raw.criadoEm,
    firings: raw.disparos,
    lastFiredAt: raw.ultimoDisparoEm,
  };
}

export function fromAlertRuleInput(input: AlertRuleInput): {
  nome: string;
  tipoEvento: BackendAlertEventType;
  limiar: number | null;
  canal: 'EMAIL';
} {
  return {
    nome: input.name,
    tipoEvento: ALERT_EVENT_TO_BACKEND[input.eventType],
    limiar: input.threshold,
    canal: 'EMAIL',
  };
}

export function toAlertFiring(raw: BackendAlertFiring): AlertFiring {
  return {
    id: raw.id,
    ruleId: raw.regraId,
    ruleName: raw.nomeAlerta,
    eventType: ALERT_EVENT_FROM_BACKEND[raw.tipoEvento],
    title: raw.titulo,
    link: raw.link,
    createdAt: raw.criadoEm,
    read: raw.lido,
    delivery: ALERT_DELIVERY_FROM_BACKEND[raw.envio],
  };
}

export function toAlertFiringList(
  dados: BackendAlertFiring[],
  resumo?: { naoLidos?: number },
): AlertFiringList {
  const items = dados.map(toAlertFiring);
  return { items, unread: resumo?.naoLidos ?? items.filter((i) => !i.read).length };
}

export function toNotificationPreferences(raw: BackendNotificationPreferences): NotificationPreferences {
  return {
    emailAlerts: raw.alertasEmail,
    criticalOnly: raw.somenteCriticas,
    weeklyDigest: raw.resumoSemanal,
    campaignReports: raw.relatoriosCampanha,
  };
}

export function fromNotificationPreferences(
  prefs: NotificationPreferences,
): Omit<BackendNotificationPreferences, 'atualizadoEm'> {
  return {
    alertasEmail: prefs.emailAlerts,
    somenteCriticas: prefs.criticalOnly,
    resumoSemanal: prefs.weeklyDigest,
    relatoriosCampanha: prefs.campaignReports,
  };
}

// ---- Domínio -> backend (escritas) ------------------------------------------

export function fromAssetInput(input: AssetInput): {
  nome: string;
  tipo: string;
  host: string;
  ip?: string;
  descricao?: string;
} {
  const ip = input.ip?.trim();
  const descricao = input.description?.trim();
  return {
    nome: input.name.trim(),
    tipo: ASSET_TYPE_TO_LABEL[input.type],
    host: input.host.trim(),
    // Extensão compatível do B10: só vão quando preenchidos (o corpo do contrato fica igual).
    ...(ip ? { ip } : {}),
    ...(descricao ? { descricao } : {}),
  };
}

export function fromUserInput(input: UserInput): {
  nome: string;
  email: string;
  perfil: string;
  departamento?: string | null;
} {
  return {
    nome: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    perfil: ROLE_TO_LABEL[input.role],
    // '' no formulário = "Sem departamento".
    ...(input.department !== undefined ? { departamento: input.department.trim() || null } : {}),
  };
}

/**
 * `destinatario` (singular) mantém o contrato original da API testado pelo Postman;
 * `destinatarios[]` é a extensão que o backend usa quando presente.
 */
export function fromCampaignInput(input: CampaignInput): {
  nome: string;
  destinatario: string;
  destinatarios: string[];
  template: string;
  confirmarEnvioTotal?: true;
  agendarPara?: string;
} {
  const destinatarios = Array.from(
    new Set(input.recipients.map((email) => email.trim().toLowerCase()).filter(Boolean)),
  );
  return {
    nome: input.name.trim(),
    destinatario: destinatarios[0] ?? '',
    destinatarios,
    template: TEMPLATE_TO_LABEL[input.template],
    // Aditivo: só vai no corpo quando a tela confirmou o envio em massa.
    ...(input.confirmMassSend ? { confirmarEnvioTotal: true as const } : {}),
    // W05: sem "enviar agora", o servidor agenda e dispara sozinho na data (ISO com fuso: Z).
    ...(input.sendNow ? {} : { agendarPara: new Date(input.scheduledAt).toISOString() }),
  };
}

/** Corpo do PATCH /campanhas/:id (W05): só os campos que mudaram. */
export function fromCampaignScheduleUpdate(update: CampaignScheduleUpdate): {
  nome?: string;
  template?: string;
  agendarPara?: string;
} {
  return {
    ...(update.name !== undefined ? { nome: update.name.trim() } : {}),
    ...(update.template !== undefined ? { template: TEMPLATE_TO_LABEL[update.template] } : {}),
    ...(update.scheduledAt !== undefined ? { agendarPara: new Date(update.scheduledAt).toISOString() } : {}),
  };
}

// ---- Análise de arquivos (contrato do B04) ------------------------------------

export interface BackendFileScan {
  id: string;
  nome: string;
  /** Bytes. */
  tamanho: number;
  sha256: string;
  resultado: string;
  ameaca: string | null;
  analisadoEm: string;
  /** Segunda opinião do VirusTotal (B20); null nas análises anteriores a ela. */
  segundaOpiniao?: BackendSecondOpinion | null;
  /** Só para Administrador e Analista em GET /arquivos/analises. */
  usuario?: { nome: string; email: string } | null;
  /** B23: a detecção é de uma regra YARA própria do Baluarte. */
  regraPropria?: boolean;
  /** B23: campanha de onde veio o anexo; null no envio avulso. */
  campanha?: { id: string; nome: string } | null;
}

/** Campanha recebida (GET /arquivos/campanhas-recebidas, B23). */
/** Departamento como `GET /departamentos` devolve. */
export interface BackendDepartment {
  id: string;
  nome: string;
  usuarios: number;
}

export function toDepartmentOption(raw: BackendDepartment): DepartmentOption {
  return { id: String(raw.id), name: raw.nome, users: Number(raw.usuarios) || 0 };
}

/** Destinatário elegível de `GET /campanhas/destinatarios` (só id, nome, e-mail e departamento). */
export interface BackendEligibleRecipient {
  id: string;
  nome: string;
  email: string;
  departamento: string | null;
}

export interface BackendEligibleRecipientsSummary {
  total?: number;
  inativos?: number;
  pendentes?: number;
  foraDoDominio?: number;
}

export function toEligibleRecipients(
  dados: BackendEligibleRecipient[],
  resumo: BackendEligibleRecipientsSummary | undefined,
): EligibleRecipientsResponse {
  const items = (dados ?? []).map((r) => ({
    id: String(r.id),
    name: r.nome,
    email: r.email,
    department: r.departamento ?? null,
  }));
  return {
    items,
    summary: {
      total: Number(resumo?.total ?? items.length) || 0,
      inactive: Number(resumo?.inativos) || 0,
      pending: Number(resumo?.pendentes) || 0,
      outsideDomain: Number(resumo?.foraDoDominio) || 0,
    },
  };
}

export interface BackendReceivedCampaign {
  id: string;
  campanha: { id: string; nome: string };
  recebidaEm: string | null;
  anexosEnviados: number;
}

export function toReceivedCampaigns(
  dados: BackendReceivedCampaign[],
  resumo: { selecionada?: string | null } | undefined,
): ReceivedCampaignsResponse {
  const items: ReceivedCampaign[] = (dados ?? []).map((c) => ({
    id: String(c.id),
    campaign: { id: String(c.campanha.id), name: c.campanha.nome },
    receivedAt: c.recebidaEm ?? null,
    attachmentsSent: Number(c.anexosEnviados) || 0,
  }));
  const selected = resumo?.selecionada ?? null;
  return { items, selected: selected && items.some((c) => c.id === selected) ? selected : null };
}

/** Anexos reportados no relatório da campanha (B23). */
export interface BackendCampaignAttachments {
  total: number;
  ameacas: number;
  regrasProprias: number;
  lista: Array<{
    id: string;
    nome: string;
    sha256: string;
    resultado: string;
    ameaca: string | null;
    regraPropria: boolean;
    analisadoEm: string;
    destinatario: string;
  }>;
}

export function toCampaignAttachments(
  raw: BackendCampaignAttachments | undefined | null,
): CampaignAttachments {
  if (!raw) return { total: 0, threats: 0, ownRules: 0, items: [] };
  return {
    total: Number(raw.total) || 0,
    threats: Number(raw.ameacas) || 0,
    ownRules: Number(raw.regrasProprias) || 0,
    items: (raw.lista ?? []).map((a) => {
      const threat = String(a.resultado).toUpperCase() === 'AMEACA';
      return {
        id: String(a.id),
        name: a.nome,
        sha256: String(a.sha256).toLowerCase(),
        result: threat ? 'threat' : 'clean',
        threat: threat ? (a.ameaca ?? null) : null,
        ownRule: threat && a.regraPropria === true,
        scannedAt: a.analisadoEm,
        recipient: a.destinatario,
      };
    }),
  };
}

export interface BackendSecondOpinion {
  fonte: string;
  situacao: string;
  motivo: string | null;
  deteccoes: number | null;
  total: number | null;
  consultadoEm: string | null;
  link: string;
  mensagem?: string;
}

const SECOND_OPINION_STATUS: Record<string, SecondOpinionStatus> = {
  MALICIOSO: 'malicious',
  SUSPEITO: 'suspicious',
  SEM_DETECCAO: 'no_detection',
  DESCONHECIDO: 'unknown',
  INDISPONIVEL: 'unavailable',
  DESLIGADO: 'disabled',
};

const SECOND_OPINION_REASON: Record<string, SecondOpinionReason> = {
  COTA: 'quota',
  CHAVE_INVALIDA: 'invalid_key',
  LIMITE_VIRUSTOTAL: 'provider_limit',
  TEMPO_ESGOTADO: 'timeout',
  FALHA: 'failure',
};

const countOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** Situação desconhecida pelo frontend vira "indisponível" (nunca vira "sem detecção"). */
export function toSecondOpinion(
  raw: BackendSecondOpinion | null | undefined,
  sha256: string,
): SecondOpinion | null {
  if (!raw) return null;
  const status = SECOND_OPINION_STATUS[String(raw.situacao).toUpperCase()] ?? 'unavailable';
  const withCounts = status === 'malicious' || status === 'suspicious' || status === 'no_detection';
  return {
    source: 'VirusTotal',
    status,
    reason:
      status === 'unavailable'
        ? (SECOND_OPINION_REASON[String(raw.motivo).toUpperCase()] ?? 'failure')
        : null,
    detections: withCounts ? countOrNull(raw.deteccoes) : null,
    total: withCounts ? countOrNull(raw.total) : null,
    checkedAt: raw.consultadoEm ?? null,
    link: `https://www.virustotal.com/gui/file/${sha256}`,
  };
}

export function toFileScan(raw: BackendFileScan): FileScan {
  const threat = String(raw.resultado).toUpperCase() === 'AMEACA';
  const scan: FileScan = {
    id: String(raw.id),
    name: raw.nome,
    size: Number(raw.tamanho) || 0,
    sha256: String(raw.sha256).toLowerCase(),
    result: threat ? 'threat' : 'clean',
    threat: threat ? (raw.ameaca ?? null) : null,
    scannedAt: raw.analisadoEm,
    secondOpinion: null,
    // Servidor antigo sem o campo: deriva do nome da ameaça pela mesma regra.
    ownRule: threat && (typeof raw.regraPropria === 'boolean' ? raw.regraPropria : isOwnRule(raw.ameaca)),
    campaign: raw.campanha ? { id: String(raw.campanha.id), name: raw.campanha.nome } : null,
  };
  scan.secondOpinion = toSecondOpinion(raw.segundaOpiniao, scan.sha256);
  if (raw.usuario) scan.uploadedBy = { name: raw.usuario.nome, email: raw.usuario.email };
  return scan;
}

export interface BackendFileScanSummary {
  total?: number;
  pagina?: number;
  tamanho?: number;
}

/** Página de GET /arquivos/analises (`dados` + `resumo`, B17). */
export function toFileScanList(
  dados: BackendFileScan[],
  resumo: BackendFileScanSummary | undefined,
  fallback: { page: number; pageSize: number },
): FileScanListResponse {
  const items = (dados ?? []).map(toFileScan);
  return {
    items,
    total: typeof resumo?.total === 'number' ? resumo.total : items.length,
    page: typeof resumo?.pagina === 'number' ? resumo.pagina : fallback.page,
    pageSize: typeof resumo?.tamanho === 'number' ? resumo.tamanho : fallback.pageSize,
  };
}

// ---- Auditoria ----------------------------------------------------------------

export interface BackendAuditEntry {
  id: string;
  acao: string;
  detalhe: string | null;
  quando: string;
  usuario: { id: string; nome: string; email: string } | null;
  /** #22: `automatico` = sem usuário; `removido` = autor com a conta excluída. */
  origem?: 'usuario' | 'automatico' | 'removido';
}

const ORIGEM_AUDITORIA: Record<string, AuditOrigin> = {
  usuario: 'user',
  automatico: 'automatic',
  removido: 'removed',
};

export interface BackendAuditSummary {
  total?: number;
  pagina?: number;
  tamanho?: number;
  acoes?: string[];
}

export function toAuditEntry(raw: BackendAuditEntry): AuditEntry {
  return {
    id: raw.id,
    action: raw.acao,
    detail: raw.detalhe ?? null,
    at: raw.quando,
    user: raw.usuario ? { id: raw.usuario.id, name: raw.usuario.nome, email: raw.usuario.email } : null,
    // Sem o campo (API anterior ao #22): com autor é `user`; sem autor fica `null`, porque
    // não dá para saber se foi o sistema ou uma conta excluída (nunca chutar "sistema").
    origin: (raw.origem && ORIGEM_AUDITORIA[raw.origem]) || (raw.usuario ? 'user' : null),
  };
}

/** Lista paginada de GET /auditoria (`dados` + `resumo`). */
export function toAuditList(
  dados: BackendAuditEntry[],
  resumo: BackendAuditSummary | undefined,
  fallback: { page: number; pageSize: number },
): AuditListResponse {
  const items = (dados ?? []).map(toAuditEntry);
  return {
    items,
    total: typeof resumo?.total === 'number' ? resumo.total : items.length,
    page: typeof resumo?.pagina === 'number' ? resumo.pagina : fallback.page,
    pageSize: typeof resumo?.tamanho === 'number' ? resumo.tamanho : fallback.pageSize,
    actions: Array.isArray(resumo?.acoes)
      ? resumo.acoes.filter((a): a is string => typeof a === 'string')
      : [],
  };
}

// ---- Aviso de monitoramento da estação (B18) ----------------------------------

export interface BackendMonitoringNotice {
  versao: string;
  rascunho: boolean;
  titulo: string;
  introducao: string;
  secoes: Array<{
    id: string;
    titulo: string;
    paragrafos?: string[];
    itens?: string[];
    observacoes?: string[];
  }>;
  ciencia: { registrada: boolean; registradaEm: string | null };
}

export interface BackendMonitoringAcknowledgementResult {
  versao: string;
  registradaEm: string;
  nova: boolean;
}

export interface BackendMonitoringAcknowledgement {
  id: string;
  versao: string;
  registradaEm: string;
  usuario: { id: string; nome: string; email: string; perfil: string; status: string };
}

export interface BackendMonitoringAcknowledgementSummary {
  total?: number;
  pagina?: number;
  tamanho?: number;
  versaoAtual?: string;
  pendentesVersaoAtual?: number;
}

/** GET /monitoramento/aviso: o texto chega pronto da API; aqui só muda o idioma dos campos. */
export function toMonitoringNotice(raw: BackendMonitoringNotice): MonitoringNotice {
  return {
    version: raw.versao,
    draft: raw.rascunho === true,
    title: raw.titulo,
    intro: raw.introducao ?? '',
    sections: (raw.secoes ?? []).map((section) => ({
      id: section.id,
      title: section.titulo,
      paragraphs: section.paragrafos ?? [],
      items: section.itens ?? [],
      notes: section.observacoes ?? [],
    })),
    acknowledged: raw.ciencia?.registrada === true,
    acknowledgedAt: raw.ciencia?.registradaEm ?? null,
  };
}

export function toMonitoringAcknowledgementResult(
  raw: BackendMonitoringAcknowledgementResult,
): MonitoringAcknowledgementResult {
  return { version: raw.versao, acknowledgedAt: raw.registradaEm, created: raw.nova === true };
}

export function toMonitoringAcknowledgement(
  raw: BackendMonitoringAcknowledgement,
): MonitoringAcknowledgement {
  return {
    id: raw.id,
    version: raw.versao,
    acknowledgedAt: raw.registradaEm,
    user: {
      id: raw.usuario.id,
      name: raw.usuario.nome,
      email: raw.usuario.email,
      role: roleFromLabel(raw.usuario.perfil),
      status: USER_STATUS_FROM_LABEL[norm(raw.usuario.status)] ?? 'active',
    },
  };
}

/** Lista paginada de GET /monitoramento/ciencias (`dados` + `resumo`). */
export function toMonitoringAcknowledgementList(
  dados: BackendMonitoringAcknowledgement[],
  resumo: BackendMonitoringAcknowledgementSummary | undefined,
  fallback: { page: number; pageSize: number },
): MonitoringAcknowledgementListResponse {
  const items = (dados ?? []).map(toMonitoringAcknowledgement);
  return {
    items,
    total: typeof resumo?.total === 'number' ? resumo.total : items.length,
    page: typeof resumo?.pagina === 'number' ? resumo.pagina : fallback.page,
    pageSize: typeof resumo?.tamanho === 'number' ? resumo.tamanho : fallback.pageSize,
    currentVersion: typeof resumo?.versaoAtual === 'string' ? resumo.versaoAtual : '',
    pendingCurrentVersion: typeof resumo?.pendentesVersaoAtual === 'number' ? resumo.pendentesVersaoAtual : 0,
  };
}

// ---- Estações monitoradas (B13) ---------------------------------------------

export interface BackendStation {
  id: string;
  ativoId: string;
  nome: string;
  host: string;
  identificador: string;
  sistema: string;
  soNome?: string | null;
  soVersao?: string | null;
  soBuild?: string | null;
  soPlataforma?: string | null;
  /** "Online" | "Offline", calculado pelo servidor a partir do último contato. */
  status: string;
  ultimoContato: string;
  inscritaEm: string;
  inventarioEm: string | null;
  totalProgramas: number;
  totalPortas: number;
  /** B14: último cruzamento com as bases de vulnerabilidades (null: nunca). */
  verificadaEm?: string | null;
  /** W02: arquivos maliciosos presentes na última coleta (ausente na API sem o W02). */
  ameacasAtivas?: number;
  /** B14 no detalhe; DT37 também na lista: achados da estação, todos e os em aberto. */
  totalAchados?: number;
  achadosAbertos?: number;
}

export interface BackendStationDetail extends BackendStation {
  janelaOfflineS: number;
  programas: Array<{ nome: string; versao: string; fornecedor: string | null; fonte: string }>;
  portas: Array<{ porta: number; protocolo: string; endereco: string; processo: string | null }>;
  /** W02: detecções de malware nas pastas de risco (ausente na API sem o W02). */
  totalAmeacas?: number;
  ameacas?: Array<{
    id: string;
    deteccao: string;
    caminho: string;
    sha256: string | null;
    regras: string;
    detectadaEm: string;
    vistaEm: string;
    removidaEm: string | null;
    ativa: boolean;
  }>;
}

// ---- Código de vínculo da estação (#9) ---------------------------------------

export interface BackendStationEnrollmentCode {
  idVinculo: string;
  codigo: string;
  expiraEm: string;
}

export interface BackendStationEnrollment {
  idVinculo: string;
  nome: string;
  host: string | null;
  ip?: string | null;
  criadoEm: string;
  expiraEm: string;
  /** "pendente" | "consumido" | "expirado". */
  estado: string;
  assetId: string | null;
}

const ENROLLMENT_STATE: Record<string, StationEnrollmentState> = {
  pendente: 'pending',
  consumido: 'consumed',
  expirado: 'expired',
};

export function toStationEnrollmentCode(raw: BackendStationEnrollmentCode): StationEnrollmentCode {
  return { id: raw.idVinculo, code: raw.codigo, expiresAt: raw.expiraEm };
}

export function toStationEnrollment(raw: BackendStationEnrollment): StationEnrollment {
  // Estado que a tela não conhece fica "unknown": nem pendente (revogável) nem expirado.
  return {
    id: raw.idVinculo,
    name: raw.nome,
    host: raw.host ?? null,
    createdAt: raw.criadoEm,
    expiresAt: raw.expiraEm,
    state: ENROLLMENT_STATE[raw.estado] ?? 'unknown',
    assetId: raw.assetId ?? null,
  };
}

export function fromStationEnrollmentInput(input: StationEnrollmentInput): Record<string, string> {
  const body: Record<string, string> = { nome: input.name.trim() };
  const host = input.host?.trim();
  if (host) body.host = host;
  const description = input.description?.trim();
  if (description) body.descricao = description;
  return body;
}

// ---- Tokens da API externa (W03, US-014) -------------------------------------

export interface BackendApiToken {
  id: string;
  descricao: string;
  escopos: string[];
  finalToken: string;
  criadoEm: string;
  expiraEm: string;
  ultimoUsoEm: string | null;
  revogadoEm: string | null;
  /** "ativo" | "expirado" | "revogado". */
  estado: string;
}

export interface BackendApiTokenIssued {
  id: string;
  token: string;
  finalToken: string;
  descricao: string;
  escopos: string[];
  criadoEm: string;
  expiraEm: string;
}

const API_TOKEN_STATE: Record<string, ApiTokenState> = {
  ativo: 'active',
  expirado: 'expired',
  revogado: 'revoked',
};
const API_TOKEN_SCOPES: readonly ApiTokenScope[] = ['vulnerabilidades', 'ativos', 'dashboard', 'campanhas'];

/** Escopo que a tela não conhece fica de fora (nunca vira um escopo conhecido por engano). */
function toApiTokenScopes(raw: string[] | undefined): ApiTokenScope[] {
  return (raw ?? []).filter((s): s is ApiTokenScope => (API_TOKEN_SCOPES as readonly string[]).includes(s));
}

export function toApiToken(raw: BackendApiToken): ApiToken {
  return {
    id: raw.id,
    description: raw.descricao,
    scopes: toApiTokenScopes(raw.escopos),
    lastChars: raw.finalToken,
    createdAt: raw.criadoEm,
    expiresAt: raw.expiraEm,
    lastUsedAt: raw.ultimoUsoEm ?? null,
    revokedAt: raw.revogadoEm ?? null,
    // Estado desconhecido nem é ativo (revogável) nem encerrado.
    state: API_TOKEN_STATE[raw.estado] ?? 'unknown',
  };
}

export function toApiTokenIssued(raw: BackendApiTokenIssued): ApiTokenIssued {
  return {
    id: raw.id,
    token: raw.token,
    lastChars: raw.finalToken,
    description: raw.descricao,
    scopes: toApiTokenScopes(raw.escopos),
    createdAt: raw.criadoEm,
    expiresAt: raw.expiraEm,
  };
}

export function fromApiTokenInput(input: ApiTokenInput): {
  descricao: string;
  escopos: ApiTokenScope[];
  validadeDias: number;
} {
  return {
    descricao: input.description.trim(),
    escopos: [...input.scopes],
    validadeDias: input.validityDays,
  };
}

export interface BackendStationSummary {
  total?: number;
  online?: number;
  offline?: number;
  janelaOfflineS?: number;
  /** DT37: achados das estações inscritas e das removidas. */
  achados?: {
    estacoes: { total: number; abertos: number };
    estacoesRemovidas: { total: number; abertos: number };
  };
  /** DT37: estações removidas que deixaram achados. */
  estacoesRemovidas?: Array<{
    nome: string | null;
    host: string | null;
    removidaEm: string | null;
    total: number;
    abertos: number;
  }>;
}

const SOFTWARE_SOURCES: readonly SoftwareSource[] = ['programs', 'deb_packages', 'rpm_packages', 'apps'];

export function toStation(raw: BackendStation): Station {
  return {
    id: raw.id,
    assetId: raw.ativoId,
    name: raw.nome,
    host: raw.host,
    identifier: raw.identificador,
    os: raw.sistema,
    osPlatform: raw.soPlataforma ?? null,
    osBuild: raw.soBuild ?? null,
    status: norm(raw.status) === 'online' ? 'online' : 'offline',
    lastSeenAt: raw.ultimoContato,
    enrolledAt: raw.inscritaEm,
    inventoryAt: raw.inventarioEm ?? null,
    softwareCount: Number(raw.totalProgramas) || 0,
    portCount: Number(raw.totalPortas) || 0,
    verifiedAt: raw.verificadaEm ?? null,
    activeThreats: countOrNull(raw.ameacasAtivas),
    // DT37: ausente (API anterior) fica null, nunca 0: "sem achado" seria uma afirmação.
    findingsTotal: typeof raw.totalAchados === 'number' ? raw.totalAchados : null,
    findingsOpen: typeof raw.achadosAbertos === 'number' ? raw.achadosAbertos : null,
  };
}

const THREAT_DETECTIONS: Record<string, ThreatDetection> = { YARA: 'yara', HASH: 'hash' };

function toStationThreat(raw: NonNullable<BackendStationDetail['ameacas']>[number]): StationThreat {
  return {
    id: raw.id,
    detection: THREAT_DETECTIONS[raw.deteccao] ?? 'other',
    path: raw.caminho,
    sha256: raw.sha256 ?? null,
    rules: raw.regras,
    detectedAt: raw.detectadaEm,
    lastSeenAt: raw.vistaEm,
    removedAt: raw.removidaEm ?? null,
    active: raw.removidaEm == null,
  };
}

function toStationPort(raw: BackendStationDetail['portas'][number]): StationPort {
  return {
    port: Number(raw.porta),
    protocol: String(raw.protocolo).toUpperCase() === 'UDP' ? 'UDP' : 'TCP',
    address: raw.endereco,
    process: raw.processo ?? null,
  };
}

export function toStationDetail(raw: BackendStationDetail): StationDetail {
  return {
    ...toStation(raw),
    offlineAfterSec: Number(raw.janelaOfflineS) || 0,
    software: raw.programas.map((p) => ({
      name: p.nome,
      version: p.versao ?? '',
      vendor: p.fornecedor ?? null,
      source: (SOFTWARE_SOURCES as readonly string[]).includes(p.fonte)
        ? (p.fonte as SoftwareSource)
        : 'other',
    })),
    ports: raw.portas.map(toStationPort),
    findingsTotal: Number(raw.totalAchados) || 0,
    findingsOpen: Number(raw.achadosAbertos) || 0,
    threats: Array.isArray(raw.ameacas) ? raw.ameacas.map(toStationThreat) : null,
    threatsTotal: countOrNull(raw.totalAmeacas),
  };
}

/** Resposta de POST /estacoes/:id/verificar (B14). */
export interface BackendStationVerification {
  /** DT17; ausente em backend anterior, que sempre gravava (conta como completa). */
  completa?: boolean;
  verificadaEm: string | null;
  programasConsultados: number;
  programasSemCobertura: number;
  vulnerabilidadesEncontradas: number;
  achadosNovos: number;
  achadosExistentes: number;
  /** B36; ausente em backend anterior. */
  achadosResolvidos?: number;
  /** DT23; ausentes em backend anterior. */
  resolvidosPorVersao?: number;
  resolvidosForaDoInventario?: number;
  semCvss: number;
  semCorrecao?: number;
  pendentes: number;
  falhas: string[];
}

export function toStationVerification(raw: BackendStationVerification): StationVerification {
  return {
    complete: raw.completa !== false,
    verifiedAt: raw.verificadaEm ?? null,
    noFix: Number(raw.semCorrecao) || 0,
    checkedPrograms: Number(raw.programasConsultados) || 0,
    uncoveredPrograms: Number(raw.programasSemCobertura) || 0,
    vulnerabilitiesFound: Number(raw.vulnerabilidadesEncontradas) || 0,
    newFindings: Number(raw.achadosNovos) || 0,
    existingFindings: Number(raw.achadosExistentes) || 0,
    resolvedFindings: Number(raw.achadosResolvidos) || 0,
    resolvedByVersion: Number(raw.resolvidosPorVersao) || 0,
    resolvedMissing: Number(raw.resolvidosForaDoInventario) || 0,
    noCvss: Number(raw.semCvss) || 0,
    pending: Number(raw.pendentes) || 0,
    failures: (raw.falhas ?? []).filter((f): f is VulnerabilitySource => f === 'OSV' || f === 'NVD'),
  };
}

export function toStationList(
  raw: BackendStation[],
  resumo: BackendStationSummary = {},
): StationListResponse {
  const items = raw.map(toStation);
  const online = items.filter((s) => s.status === 'online').length;
  return {
    items,
    summary: {
      total: resumo.total ?? items.length,
      online: resumo.online ?? online,
      offline: resumo.offline ?? items.length - online,
      offlineAfterSec: resumo.janelaOfflineS ?? 0,
      findings: resumo.achados
        ? {
            stations: { total: resumo.achados.estacoes.total, open: resumo.achados.estacoes.abertos },
            removedStations: {
              total: resumo.achados.estacoesRemovidas.total,
              open: resumo.achados.estacoesRemovidas.abertos,
            },
          }
        : null,
    },
    removedStations: resumo.estacoesRemovidas
      ? resumo.estacoesRemovidas.map((r) => ({
          name: r.nome ?? null,
          host: r.host ?? null,
          removedAt: r.removidaEm ?? null,
          total: r.total,
          open: r.abertos,
        }))
      : null,
  };
}

export interface BackendAuditIntegrity {
  integra: boolean;
  registrosVerificados: number;
  travaNoBanco?: boolean;
  primeiraQuebra?: { id: string; timestamp: string; motivo?: string } | null;
}

const AUDIT_BREAK_REASON: Record<string, AuditChainBreakReason> = {
  SEM_HASH: 'missing_hash',
  CONTEUDO_ALTERADO: 'content_altered',
  ELO_QUEBRADO: 'broken_link',
};

/** Verificação da cadeia de hash (GET /auditoria/integridade). */
export function toAuditIntegrity(raw: BackendAuditIntegrity): AuditIntegrity {
  const quebra = raw.primeiraQuebra;
  return {
    intact: raw.integra === true,
    verifiedCount: typeof raw.registrosVerificados === 'number' ? raw.registrosVerificados : 0,
    databaseLock: raw.travaNoBanco === true,
    firstBreak: quebra
      ? { id: quebra.id, at: quebra.timestamp, reason: AUDIT_BREAK_REASON[quebra.motivo ?? ''] ?? 'unknown' }
      : null,
  };
}
