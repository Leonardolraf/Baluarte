// -----------------------------------------------------------------------------
// Modelos de domínio do Baluarte (frontend).
// Identificadores em inglês (contrato do código); rótulos exibidos ao usuário
// vivem em `@/lib` (pt-BR). A camada `services/adapters.ts` converte o contrato
// do backend Express (campos em português) para estes tipos.
// -----------------------------------------------------------------------------

// ---- RBAC -------------------------------------------------------------------

export type RBACRole = 'admin' | 'analyst' | 'collaborator';

export const RBAC_ROLES: readonly RBACRole[] = ['admin', 'analyst', 'collaborator'] as const;

export type UserStatus = 'active' | 'inactive' | 'pending';

export interface User {
  id: string;
  name: string;
  email: string;
  role: RBACRole;
  status: UserStatus;
  department?: string;
  createdAt: string;
  lastLoginAt?: string | null;
}

export type AuthUser = Pick<User, 'id' | 'name' | 'email' | 'role'> & {
  /**
   * Ciência do aviso de monitoramento pendente, de `GET /me` (`cienciaAvisoPendente`, 19/10/2026).
   * `null` quando a API não manda o campo — **desconhecido, nunca "nada pendente"**: concluir
   * `false` por ausência erraria para o lado tranquilizador, e nesse caso quem decide é o 403.
   *
   * Transitório: usado na revalidação e **nunca guardado**, porque envelheceria — a pessoa
   * registra a ciência e o valor guardado continuaria dizendo que falta.
   */
  noticePending?: boolean | null;
};

export interface UserInput {
  name: string;
  email: string;
  role: RBACRole;
  status?: UserStatus;
  department?: string;
}

// ---- Autenticação -----------------------------------------------------------

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

/** Claims do JWT emitido pela API (HS256; o mock gera o mesmo formato). */
export interface JwtPayload {
  sub: string;
  email: string;
  name?: string;
  role: RBACRole;
  iat: number;
  exp: number;
}

export interface PasswordResetRequest {
  email: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

// ---- Severidade / CVSS ------------------------------------------------------

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'] as const;

export interface CvssScore {
  version: '3.1';
  /** Ex.: CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H */
  vector: string;
  /** 0.0 – 10.0 */
  base: number;
}

// ---- Ativos -----------------------------------------------------------------

/** `workstation`: estação inscrita pelo agente osquery (B07); só nasce pela inscrição, nunca pelo cadastro. */
export type AssetType = 'server' | 'application' | 'network' | 'database' | 'workstation';

/** Tipos aceitos no cadastro manual de ativo (a estação de trabalho fica de fora). */
export const ASSET_TYPES: readonly AssetType[] = ['server', 'application', 'network', 'database'] as const;

export type AssetStatus = 'active' | 'inactive';

export interface Asset {
  id: string;
  name: string;
  type: AssetType;
  host: string;
  ip?: string | null;
  description?: string | null;
  status: AssetStatus;
  owner?: string;
  createdAt: string;
  lastScanAt?: string | null;
  openFindings: number;
  /**
   * Nota de risco 0–100 calculada pelo servidor a cada leitura (B25): 10 × críticas + 7 × altas +
   * 4 × médias + 1 × baixa abertas, com teto 100. Ausente em API sem a nota.
   */
  riskScore?: number;
  /** Achados abertos por severidade (base da nota). */
  openBySeverity?: Record<Severity, number>;
}

/** Ativo no ranking de maior risco do dashboard (B25). */
export interface AssetRisk {
  id: string;
  name: string;
  host: string;
  riskScore: number;
  openFindings: number;
  openBySeverity: Record<Severity, number>;
}

export interface AssetInput {
  name: string;
  type: AssetType;
  host: string;
  ip?: string;
  description?: string;
}

// ---- Vulnerabilidades -------------------------------------------------------

export type VulnerabilityStatus = 'open' | 'in_review' | 'remediating' | 'resolved' | 'accepted';

export const VULNERABILITY_STATUSES: readonly VulnerabilityStatus[] = [
  'open',
  'in_review',
  'remediating',
  'resolved',
  'accepted',
] as const;

export type EvidenceKind = 'request' | 'response' | 'log' | 'hash' | 'screenshot' | 'note';

export interface Evidence {
  id: string;
  kind: EvidenceKind;
  label: string;
  /** Conteúdo bruto (headers, payloads, hashes) — renderizado em `font-mono`. */
  content: string;
  capturedAt: string;
}

export interface RemediationStep {
  order: number;
  title: string;
  description: string;
  effort: 'low' | 'medium' | 'high';
}

export interface VulnerabilityHistoryEntry {
  id: string;
  at: string;
  /** Quem fez (ausente quando o dado não diz: a detecção é da varredura, não de uma pessoa). */
  actor?: string;
  action: 'detected' | 'status_changed' | 'commented' | 'rescanned' | 'assigned';
  from?: VulnerabilityStatus;
  to?: VulnerabilityStatus;
  note?: string;
}

export interface Vulnerability {
  id: string;
  title: string;
  /** Ex.: CVE-2021-44228 (pode não existir para achados de configuração). */
  cve?: string | null;
  /** Tipo de falha, ex.: CWE-89 (injeção de SQL). */
  cwe?: string | null;
  /** Ex.: A03:2021 */
  owaspId: string;
  /** Ex.: Injection */
  owaspCategory: string;
  cvss: CvssScore;
  severity: Severity;
  status: VulnerabilityStatus;
  assetId: string;
  assetName: string;
  assetHost: string;
  /** Componente afetado, ex.: log4j-core */
  /**
   * Programa afetado, quando o servidor sabe qual é: achado de estação (B14) traz o programa
   * instalado. O scanner OWASP não identifica componente, então ali é `null` — e a tela mostra
   * "—", nunca a categoria OWASP no lugar (DT33).
   */
  affectedComponent: string | null;
  affectedVersion?: string | null;
  fixedVersion?: string | null;
  /** Hash SHA-256 do artefato afetado, quando aplicável. */
  artifactHash?: string | null;
  description: string;
  evidence: Evidence[];
  remediation: RemediationStep[];
  references: string[];
  detectedAt: string;
  updatedAt: string;
  history: VulnerabilityHistoryEntry[];
  /**
   * O histórico explica o status atual? `false` quando há mudanças de status sem registro
   * (o servidor ainda não tem tabela de histórico: B25b). Ausente = não informado.
   */
  historyComplete?: boolean;
  /** De onde o achado veio: a varredura que o gerou (só no detalhe). */
  origin?: { scanId: string; scanStartedAt: string; assetId: string } | null;
  /**
   * DT37: achado de estação que foi removida — nome e host gravados na exclusão e quando ela
   * aconteceu (`removedAt` null nos achados anteriores ao DT37, sem data registrada). Null nos demais.
   */
  removedStation?: RemovedStationRef | null;
}

export interface RemovedStationRef {
  name: string;
  host: string | null;
  removedAt: string | null;
}

/**
 * Origem do achado (DT37): varredura de ativo, estação inscrita ou estação removida. As três
 * somam o total; os de estação removida não aparecem em nenhuma estação.
 */
export type VulnerabilityOrigin = 'scanner' | 'station' | 'removed_station';

export interface OriginCount {
  scanner: number;
  station: number;
  removedStation: number;
}

export interface VulnerabilityFilters {
  severity?: Severity | 'all';
  status?: VulnerabilityStatus | 'all';
  query?: string;
  /** Só os achados das varreduras deste ativo (`ativoId` no servidor; ativo inexistente → 404). */
  assetId?: string;
  /** DT37: só os achados desta origem (`origem` no servidor). */
  origin?: VulnerabilityOrigin | 'all';
}

export interface VulnerabilitySummary {
  total: number;
  bySeverity: Record<Severity, number>;
  byStatus: Record<VulnerabilityStatus, number>;
  assets: number;
  /** DT37: o filtro por origem (soma = total); null quando o servidor não informa. */
  byOrigin: OriginCount | null;
}

/** Tamanho padrão da página da lista de vulnerabilidades (o servidor aceita até 100). */
export const VULN_PAGE_SIZE = 20;

/** Colunas pelas quais a lista de vulnerabilidades ordena (no servidor). */
export type VulnerabilitySortKey = 'severity' | 'title' | 'cvss' | 'detectedAt';

/** Página pedida à lista (paginação e ordenação no servidor, B25). */
export interface VulnerabilityListOptions {
  /** A partir de 1. Padrão 1. */
  page?: number;
  /** Padrão `VULN_PAGE_SIZE` (20); o servidor aceita até 100. */
  pageSize?: number;
  /** `null`/ausente: a mais recente primeiro. */
  sort?: SortState<VulnerabilitySortKey> | null;
}

export interface VulnerabilityListResponse {
  /** Só a página pedida. */
  items: Vulnerability[];
  /** Números do filtro inteiro (não só da página). */
  summary: VulnerabilitySummary;
  page: number;
  pageSize: number;
}

/** Relatório de vulnerabilidades exportado (B24): o arquivo e o nome sugerido para salvar. */
export interface VulnerabilityReportFile {
  blob: Blob;
  filename: string;
}

// ---- Varreduras -------------------------------------------------------------

/** `cancelled` (W09): cancelada pelo usuário em fila ou em andamento; não tem achados. */
export type ScanStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface ScanReport {
  id: string;
  assetId: string;
  assetName: string;
  assetHost: string;
  status: ScanStatus;
  scanner: string;
  startedAt: string;
  finishedAt?: string | null;
  /** Quando foi cancelada (W09); null nos outros status. */
  cancelledAt?: string | null;
  durationSec?: number | null;
  findingsCount: number;
  findingsBySeverity: Record<Severity, number>;
  /** 0 a 100: 0 na fila, 1 a 99 em andamento, 100 concluída (B26; calculado pelo servidor na leitura). */
  progress: number;
  /** Etapa legível ("Na fila", "Testando injeção", "Concluída"...). */
  stage: string;
  /** Quando a varredura conclui (ou concluiu), em ISO 8601; null se o servidor não informou. */
  estimatedCompletionAt: string | null;
  /** W01: simulada (padrão) ou real (OWASP ZAP + Nuclei num worker). Ausente = simulada. */
  mode?: ScanMode;
  /** W01: por que a varredura real falhou (só com status `failed`). */
  error?: string | null;
}

export type ScanMode = 'simulated' | 'real';

/** W01: o que o servidor permite na varredura real (GET /scans/configuracao). */
export interface ScanConfig {
  realMode: boolean;
  tools: string[];
  /** Hosts de ativo que o servidor autoriza a varrer de verdade (comparação exata, sem caixa). */
  authorizedHosts: string[];
}

// ---- Campanhas de phishing --------------------------------------------------

export type CampaignStatus = 'draft' | 'scheduled' | 'active' | 'completed' | 'cancelled';

export const CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  'draft',
  'scheduled',
  'active',
  'completed',
  'cancelled',
] as const;

export type CampaignTemplate = 'urgency' | 'authority' | 'curiosity';

export const CAMPAIGN_TEMPLATES: readonly CampaignTemplate[] = ['urgency', 'authority', 'curiosity'] as const;

export interface CampaignMetrics {
  recipients: number;
  sent: number;
  /**
   * Aberturas do e-mail. `null` quando a fonte não sabe: o item de `GET /campanhas` de uma API
   * anterior ao DT39 não traz o funil, e afirmar 0 ali diria "ninguém abriu" sobre uma campanha
   * que pode ter sido aberta por todos. Desde o DT39 a lista traz o funil do servidor.
   */
  opened: number | null;
  clicked: number;
  submitted: number;
  reported: number;
  /**
   * Quem clicou e concluiu o treinamento. `null` quando a fonte não sabe (API anterior ao DT39
   * sem `treinados` na lista): "—" na tela, nunca "0%".
   */
  trained: number | null;
  /** Percentuais 0–100, calculados sobre `sent`; `null` junto com a contagem correspondente. */
  openRate: number | null;
  clickRate: number;
  submitRate: number;
  reportRate: number;
  /** Percentual de quem clicou e concluiu o treinamento; `null` junto com `trained`. */
  trainedRate: number | null;
}

export interface Campaign {
  id: string;
  name: string;
  template: CampaignTemplate;
  targetGroup: string;
  status: CampaignStatus;
  scheduledAt: string;
  startedAt?: string | null;
  endedAt?: string | null;
  createdBy: string;
  createdAt: string;
  /** Módulo de treinamento contextual associado ao template; nulo quando a API não o expõe. */
  trainingId?: string | null;
  metrics: CampaignMetrics;
  /**
   * W05: agendamento real. `null`/ausente = campanha enviada na criação (ou API anterior ao W05,
   * que nunca agendava de fato).
   */
  schedule?: CampaignSchedule | null;
}

/** Por que uma campanha agendada foi cancelada (a mão ou pelo disparo automático). */
export type CampaignCancelReason = 'manual' | 'no_eligible_recipients' | 'mass_send_confirmation';

/** Agendamento de uma campanha (W05): o servidor dispara sozinho quando chega a hora. */
export interface CampaignSchedule {
  /** Data e hora marcadas para o disparo (ISO 8601). */
  at: string;
  /** Quando o disparo automático aconteceu; `null` enquanto espera. */
  dispatchedAt: string | null;
  /** Atraso do disparo em segundos (servidor fora do ar na hora); `null` antes do disparo. */
  delaySeconds: number | null;
  cancelledAt: string | null;
  cancelReason: CampaignCancelReason | null;
  /** Ainda espera o disparo: dá para remarcar ou cancelar. */
  pending: boolean;
}

/** Alteração de uma campanha agendada antes do disparo (W05). */
export interface CampaignScheduleUpdate {
  name?: string;
  template?: CampaignTemplate;
  /** Nova data e hora (ISO 8601). */
  scheduledAt?: string;
}

export interface CampaignInput {
  name: string;
  template: CampaignTemplate;
  targetGroup: string;
  scheduledAt: string;
  /** W05: envia na criação, sem agendar (`agendarPara` fica fora do corpo). */
  sendNow?: boolean;
  /** Destinatários internos (somente domínio corporativo). */
  recipients: string[];
  /**
   * Confirmação explícita de envio em massa (`confirmarEnvioTotal: true`). O servidor recusa com
   * 422 CONFIRMACAO_ENVIO_EM_MASSA a campanha acima do limite (padrão 50) ou que cubra todos os
   * elegíveis da empresa sem ela. Ausente/false = campo omitido no corpo.
   */
  confirmMassSend?: boolean;
}

/** Departamento como opção de seleção (id para os filtros, nome para exibir). */
export interface DepartmentOption {
  id: string;
  name: string;
  /** Usuários no departamento (todos os status). */
  users: number;
}

/**
 * De onde puxar os destinatários do formulário de campanha: um ou mais departamentos
 * (pelo id de `DepartmentOption`) ou todos os usuários.
 */
export type EligibleRecipientsFilter = { departmentIds: string[] } | { all: true };

/** Pessoa que pode receber a campanha (conta Ativa e do domínio interno). */
export interface EligibleRecipient {
  id: string;
  name: string;
  email: string;
  /** Nome do departamento atual; `null` = sem departamento. */
  department: string | null;
}

export interface EligibleRecipientsResponse {
  items: EligibleRecipient[];
  /** Quem ficou de fora do filtro e por quê (a tela não deve esconder a exclusão). */
  summary: { total: number; inactive: number; pending: number; outsideDomain: number };
}

export type RecipientStage = 'sent' | 'opened' | 'clicked' | 'submitted' | 'reported';

export interface CampaignRecipient {
  id: string;
  campaignId: string;
  name: string;
  email: string;
  department: string;
  /** Nulo enquanto a campanha ainda não disparou. */
  sentAt?: string | null;
  openedAt?: string | null;
  clickedAt?: string | null;
  submittedAt?: string | null;
  reportedAt?: string | null;
  trainingCompleted: boolean;
  trainingId?: string | null;
  /** Melhorias #6: quantas vezes o link do e-mail foi aberto (cada abertura conta; o clique, uma vez). */
  linkOpens?: number;
  /** Mais de uma abertura do mesmo link: possível repasse do e-mail. */
  possibleForwarding?: boolean;
}

export interface FunnelStage {
  key: RecipientStage;
  label: string;
  value: number;
  /** Percentual sobre enviados (0–100). */
  pct: number;
}

export interface CampaignTimelineEvent {
  id: string;
  at: string;
  kind: 'scheduled' | 'started' | 'opened' | 'clicked' | 'submitted' | 'reported' | 'trained' | 'ended';
  description: string;
}

export interface CampaignReport {
  campaign: Campaign;
  recipients: CampaignRecipient[];
  funnel: FunnelStage[];
  timeline: CampaignTimelineEvent[];
  byDepartment: Array<{ department: string; recipients: number; clicked: number; clickRate: number }>;
  /** B23: anexos suspeitos que os destinatários enviaram para análise, com os vereditos. */
  attachments: CampaignAttachments;
  /** Melhorias #6: total de aberturas do link e quantos destinatários abriram mais de uma vez. */
  linkOpens?: { total: number; possibleForwardings: number };
}

export interface CampaignFilters {
  status?: CampaignStatus | 'all';
  from?: string;
  to?: string;
  query?: string;
}

// ---- Treinamento ------------------------------------------------------------

/** Resultado de reportar o e-mail simulado pelo link do rodapé. */
export interface PhishingReportResult {
  reported: true;
  reportedAt: string;
}

/**
 * Resultado de submeter o formulário de login falso (#7). Só o EVENTO: nenhum valor dos campos
 * (nunca a senha) é enviado ao servidor nem volta aqui.
 */
export interface PhishingSubmitResult {
  submitted: true;
  submittedAt: string;
}

export interface TrainingSection {
  heading: string;
  body: string;
}

export interface Training {
  id: string;
  campaignId?: string | null;
  moduleCode: string;
  title: string;
  attackType: string;
  durationMin: number;
  /** 0–100 */
  progress: number;
  completed: boolean;
  completedAt?: string | null;
  summary: string;
  sections: TrainingSection[];
  warningSigns: string[];
  bestPractices: string[];
}

// ---- Dashboard --------------------------------------------------------------

export type TimelineEventKind = 'finding' | 'scan' | 'campaign' | 'training' | 'user' | 'system';

export interface TimelineEvent {
  id: string;
  at: string;
  kind: TimelineEventKind;
  severity?: Severity;
  title: string;
  description: string;
  href?: string;
}

/**
 * KPIs do dashboard. O Colaborador recebe só a resiliência a phishing (RN-006, B10): os
 * indicadores técnicos e os de campanha chegam `null` para ele e a tela não os exibe.
 */
export interface DashboardKpis {
  openVulnerabilities: number | null;
  criticalVulnerabilities: number | null;
  /** 100 − taxa de clique; `null` enquanto nenhuma campanha foi disparada (não medido ≠ 0 %). */
  phishingResilience: number | null;
  monitoredAssets: number | null;
  activeCampaigns: number | null;
  trainedCollaborators: number | null;
  /**
   * Arquivos distintos (por SHA-256) com ameaça nos últimos 30 dias (B17). Já estão somados em
   * `criticalVulnerabilities` e no `critical` da distribuição; não em `openVulnerabilities`.
   * KPI técnico: `null` para o Colaborador, como os demais.
   */
  maliciousFiles: number | null;
}

/**
 * Um dia da evolução do risco (B25b): vulnerabilidades abertas por severidade ao fim do dia,
 * arquivos com ameaça na janela de 30 dias que terminava nele, ativos que já existiam e o
 * índice de risco técnico daquele dia, calculado pelo servidor (o último ponto é hoje).
 */
export interface RiskTrendPoint {
  /** AAAA-MM-DD (dia no fuso de Brasília). */
  date: string;
  critical: number;
  high: number;
  medium: number;
  low: number;
  maliciousFiles: number;
  assets: number;
  /** 0–100, maior = pior; a mesma fórmula do `technicalRisk`. */
  index: number;
}

export interface DashboardMetrics {
  /**
   * Risco técnico agregado (0–100, maior = pior), calculado pelo servidor (`kpis.indiceRiscoTecnico`,
   * B25b); o frontend não tem fórmula própria. `null` para o Colaborador (RN-006).
   */
  technicalRisk: number | null;
  /** Evolução do risco nos últimos 30 dias, do mais antigo a hoje (B25b); `null` para o Colaborador. */
  riskTrend: RiskTrendPoint[] | null;
  /** Risco humano agregado (0–100, maior = pior). */
  humanRisk: number;
  kpis: DashboardKpis;
  /** `null` para o Colaborador (RN-006). */
  severityDistribution: Record<Severity, number> | null;
  /**
   * DT37: as vulnerabilidades abertas por origem (soma = `kpis.openVulnerabilities`). `null` para o
   * Colaborador e quando o servidor não informa (API anterior ao DT37) — nunca zeros inventados.
   */
  openByOrigin: OriginCount | null;
  recentFindings: Vulnerability[];
  /** Os 5 ativos de maior risco (B25); vazio para o Colaborador. */
  topRiskAssets: AssetRisk[];
  recentCampaigns: Campaign[];
  recentScans: ScanReport[];
  timeline: TimelineEvent[];
  /** Treinamento disponível/pendente para o usuário atual (colaboradores); nulo quando não há. */
  pendingTraining: PendingTraining | null;
  generatedAt: string;
}

export interface PendingTraining {
  id: string;
  title: string;
  moduleCode: string;
  durationMin: number;
  campaignName?: string | null;
}

// ---- Configurações ----------------------------------------------------------

export interface NotificationPreferences {
  emailAlerts: boolean;
  criticalOnly: boolean;
  weeklyDigest: boolean;
  campaignReports: boolean;
}

export interface SecurityPolicy {
  passwordMinLength: number;
  requireMixedCase: boolean;
  requireNumberAndSymbol: boolean;
  tokenAlgorithm: string;
  /** Tempo de inatividade que encerra a sessão; o app renova o token enquanto há uso. */
  sessionExpirationMinutes: number;
  /** Teto absoluto da sessão, contado do login: nenhuma renovação passa disso. */
  sessionMaxHours: number;
  loginAttemptLimit: number;
  twoFactorEnabled: boolean;
  auditRegistersActions: boolean;
  /**
   * Trava no banco ativa: UPDATE/DELETE/TRUNCATE no AuditLog recusados (migration
   * 20261012120000_auditoria_imutavel). Sem ela a trilha ainda tem a cadeia de hash, que
   * detecta adulteração, mas o banco aceita a alteração.
   */
  auditLogImmutable: boolean;
  /** Nulo quando ainda não há política de retenção definida. */
  auditRetentionMonths: number | null;
}

/** Link de conta recebido por e-mail (convite novo ou redefinição de senha). */
export interface AccountLink {
  kind: 'invite' | 'reset';
  name: string;
  email: string;
  expiresAt: string;
}

/** Consolidado de treinamentos concluídos, calculado pela API numa só consulta. */
export interface TrainingOverview {
  campaigns: number;
  completions: number;
  clicked: number;
  pendingAfterClick: number;
  namedCompletions: number;
  people: Array<{
    name: string;
    email: string;
    department: string;
    campaigns: Array<{ id: string; name: string }>;
  }>;
  byDepartment: Array<{ department: string; completions: number }>;
}

/** Usuário recém-criado: `inviteSent` diz se o convite saiu por e-mail. */
export interface CreatedUser extends User {
  inviteSent: boolean;
}

// ---- Análise de arquivos (B04/B05) ------------------------------------------

/** Veredito do antivírus: só diz se uma assinatura CONHECIDA casou, nunca que o arquivo é seguro. */
export type FileScanResult = 'clean' | 'threat';

/**
 * Segunda opinião do VirusTotal (B20), consultada só pelo SHA-256 depois do antivírus: o arquivo
 * nunca é enviado a ele, e ela não muda o veredito principal (`result`).
 */
export type SecondOpinionStatus =
  'malicious' | 'suspicious' | 'no_detection' | 'unknown' | 'unavailable' | 'disabled';

/** Por que a segunda opinião ficou indisponível (só com `unavailable`). */
export type SecondOpinionReason = 'quota' | 'invalid_key' | 'provider_limit' | 'timeout' | 'failure';

export interface SecondOpinion {
  source: 'VirusTotal';
  status: SecondOpinionStatus;
  reason: SecondOpinionReason | null;
  /** Mecanismos que marcaram o arquivo como malicioso ou suspeito (só com veredito). */
  detections: number | null;
  /** Mecanismos que deram veredito (só com veredito). */
  total: number | null;
  /** Quando o VirusTotal respondeu (null se não respondeu ou está desligado). */
  checkedAt: string | null;
  /** Relatório público do hash no VirusTotal. */
  link: string;
}

/** Análise de um arquivo enviado. O arquivo é descartado; só o hash e o resultado ficam. */
export interface FileScan {
  id: string;
  name: string;
  /** Tamanho em bytes. */
  size: number;
  sha256: string;
  result: FileScanResult;
  /** Nome da assinatura encontrada (só quando `result` é `threat`). */
  threat: string | null;
  scannedAt: string;
  /** Segunda opinião do VirusTotal; null nas análises anteriores a ela (B20). */
  secondOpinion: SecondOpinion | null;
  /**
   * B23: a detecção veio de uma regra YARA própria do Baluarte (`YARA.Baluarte*.UNOFFICIAL`),
   * não de uma assinatura oficial do ClamAV. A tela mostra "regra própria do Baluarte".
   */
  ownRule: boolean;
  /** B23: anexo suspeito recebido numa campanha de phishing simulado; null no envio avulso. */
  campaign: { id: string; name: string } | null;
  /** Quem enviou: só vem para Administrador e Analista. */
  uploadedBy?: { name: string; email: string };
}

/**
 * Campanha de phishing simulado que o usuário recebeu (B23): o anexo suspeito pode ser ligado
 * a ela. `id` é o do destinatário na campanha (evento), o que vai no envio.
 */
export interface ReceivedCampaign {
  id: string;
  campaign: { id: string; name: string };
  receivedAt: string | null;
  attachmentsSent: number;
}

export interface ReceivedCampaignsResponse {
  items: ReceivedCampaign[];
  /** Evento do link do e-mail (página pública do treinamento/reporte), se for do próprio usuário. */
  selected: string | null;
}

/** Anexo reportado numa campanha, como o relatório mostra aos operadores (B23). */
export interface CampaignAttachment {
  id: string;
  name: string;
  sha256: string;
  result: FileScanResult;
  threat: string | null;
  ownRule: boolean;
  scannedAt: string;
  /** E-mail do destinatário que enviou o anexo para análise. */
  recipient: string;
}

export interface CampaignAttachments {
  total: number;
  threats: number;
  ownRules: number;
  items: CampaignAttachment[];
}

/** Filtros do histórico de análises (B17): resultado e paginação vão para o servidor. */
export interface FileScanFilters {
  /** Vazio ou ausente = todos os resultados. */
  result?: FileScanResult;
  /** Página (a partir de 1) e tamanho (máximo 100). */
  page?: number;
  pageSize?: number;
}

export type FileScanListResponse = Paginated<FileScan>;

/** Resposta do envio: a análise e a mensagem do servidor ("Nenhuma ameaça conhecida encontrada"…). */
export interface FileScanOutcome {
  scan: FileScan;
  message: string;
}

// ---- Auditoria --------------------------------------------------------------

/**
 * Registro da trilha de auditoria (RN-008). A ação é o código gravado pelo servidor
 * (ex.: `CRIAR_ATIVO`): texto aberto, para que ações novas apareçam sem mudar o frontend.
 */
export interface AuditEntry {
  id: string;
  action: string;
  detail: string | null;
  /** ISO 8601. */
  at: string;
  /** Autor; `null` quando a conta foi excluída ou a ação não tem autor. */
  user: { id: string; name: string; email: string } | null;
  /**
   * Origem do registro (#22, `origem` da API): `user` (autor com conta), `automatic` (ação do
   * próprio Baluarte, sem usuário) ou `removed` (o autor teve a conta excluída). `null` só quando
   * a API não mandou o campo e não há autor: aí não dá para saber qual dos dois casos é.
   */
  origin: AuditOrigin | null;
}

/** Origem de um registro da auditoria (mesma regra do histórico do achado, DT24). */
export type AuditOrigin = 'user' | 'automatic' | 'removed';

export interface AuditFilters {
  /** Código da ação; vazio ou ausente = todas. */
  action?: string;
  /** Período em dias locais (yyyy-mm-dd), inclusivo. */
  from?: string;
  to?: string;
  /** Página (a partir de 1) e tamanho (máximo 100): a paginação é do servidor. */
  page?: number;
  pageSize?: number;
}

export interface AuditListResponse extends Paginated<AuditEntry> {
  /** Ações distintas já registradas (opções do filtro). */
  actions: string[];
}

// ---- Aviso de monitoramento da estação (B18, LGPD) -----------------------------

/** Seção do aviso: parágrafos, a lista de itens (quando há) e observações depois da lista. */
export interface MonitoringNoticeSection {
  id: string;
  title: string;
  paragraphs: string[];
  items: string[];
  notes: string[];
}

/**
 * Aviso sobre o que o agente osquery coleta da estação. O texto vem da API (lugar único,
 * versionado); a ciência vale só para a `version` lida.
 */
export interface MonitoringNotice {
  version: string;
  /** Texto ainda não aprovado (a tela avisa). */
  draft: boolean;
  title: string;
  intro: string;
  sections: MonitoringNoticeSection[];
  /** Ciência do usuário atual nesta versão. */
  acknowledged: boolean;
  /** ISO 8601; `null` sem ciência. */
  acknowledgedAt: string | null;
}

export interface MonitoringAcknowledgementResult {
  version: string;
  acknowledgedAt: string;
  /** `false` quando a ciência desta versão já existia (a operação é idempotente). */
  created: boolean;
}

/** Ciência registrada, como o Administrador vê. */
export interface MonitoringAcknowledgement {
  id: string;
  version: string;
  /** ISO 8601. */
  acknowledgedAt: string;
  user: { id: string; name: string; email: string; role: RBACRole; status: UserStatus };
}

export interface MonitoringAcknowledgementFilters {
  /** Versão do texto; ausente = todas. */
  version?: string;
  page?: number;
  pageSize?: number;
}

export interface MonitoringAcknowledgementListResponse extends Paginated<MonitoringAcknowledgement> {
  currentVersion: string;
  /** Contas ativas que ainda não deram ciência da versão atual. */
  pendingCurrentVersion: number;
}

// ---- Estações monitoradas (B13) -----------------------------------------------

/** Online enquanto o último contato do agente estiver dentro da janela do servidor. */
export type StationStatus = 'online' | 'offline';

/** Estação de trabalho inscrita pelo agente osquery, como a lista mostra. */
export interface Station {
  id: string;
  assetId: string;
  /** Nome da máquina. */
  name: string;
  host: string;
  /** host_identifier do osquery (UUID da máquina). */
  identifier: string;
  /** Sistema operacional legível ("Ubuntu 22.04.4 LTS"). */
  os: string;
  /** Plataforma do osquery: windows, darwin, ubuntu, rhel… */
  osPlatform: string | null;
  osBuild: string | null;
  status: StationStatus;
  lastSeenAt: string;
  enrolledAt: string;
  /** Último inventário recebido (null antes da primeira coleta). */
  inventoryAt: string | null;
  softwareCount: number;
  portCount: number;
  /** Último cruzamento do inventário com as bases de vulnerabilidades (B14); null: nunca. */
  verifiedAt: string | null;
  /**
   * W02: arquivos maliciosos presentes na última coleta das pastas de risco. null = a API não
   * informou (versão sem o W02): desconhecido, nunca "nenhum".
   */
  activeThreats: number | null;
  /**
   * Achados da estação (programas com CVE, B14): todos e os ainda em aberto. Na lista, null quando
   * o servidor não informa (API anterior ao DT37); no detalhe, sempre número.
   */
  findingsTotal: number | null;
  findingsOpen: number | null;
}

/** DT37: achados de uma estação removida, agrupados pela estação de onde vieram. */
export interface RemovedStationFindings {
  /** Nome e host gravados na exclusão (null se o servidor não tiver o dado). */
  name: string | null;
  host: string | null;
  /** Quando foi removida; null nos achados anteriores ao DT37 (sem data registrada). */
  removedAt: string | null;
  total: number;
  open: number;
}

/** Origem do programa no inventário (tabela do osquery). */
export type SoftwareSource = 'programs' | 'deb_packages' | 'rpm_packages' | 'apps' | 'other';

export interface StationSoftware {
  name: string;
  /** Vazio quando o sistema não informa a versão. */
  version: string;
  vendor: string | null;
  source: SoftwareSource;
}

export interface StationPort {
  port: number;
  protocol: 'TCP' | 'UDP';
  /** Endereço em escuta (0.0.0.0 = todas as interfaces). */
  address: string;
  process: string | null;
}

/** Como o agente reconheceu o arquivo malicioso (W02): regra YARA própria ou SHA-256 conhecido. */
export type ThreatDetection = 'yara' | 'hash' | 'other';

/** Arquivo malicioso encontrado pelo agente numa pasta de risco da estação (W02). */
export interface StationThreat {
  id: string;
  detection: ThreatDetection;
  /** Caminho do arquivo na estação. */
  path: string;
  sha256: string | null;
  /** Regra(s) YARA que casaram, ou SHA256_CONHECIDO na detecção por hash. */
  rules: string;
  detectedAt: string;
  lastSeenAt: string;
  /** Quando deixou de aparecer na coleta (remoção não confirmada); null = ainda presente. */
  removedAt: string | null;
  active: boolean;
}

export interface StationDetail extends Station {
  /** Segundos sem contato até a estação virar offline. */
  offlineAfterSec: number;
  software: StationSoftware[];
  ports: StationPort[];
  findingsTotal: number;
  findingsOpen: number;
  /** W02: detecções de malware (as ativas primeiro); null = a API não informou (desconhecido). */
  threats: StationThreat[] | null;
  threatsTotal: number | null;
}

/** Base pública consultada no cruzamento do inventário (B14). */
export type VulnerabilitySource = 'OSV' | 'NVD';

/** Resultado de POST /estacoes/:id/verificar (B14). */
export interface StationVerification {
  /**
   * DT17: true só quando a verificação terminou inteira (nada pendente, todas as bases
   * responderam). Incompleta não registra nada nem muda a data da última verificação.
   */
  complete: boolean;
  /** Última verificação completa (null se nunca completou). */
  verifiedAt: string | null;
  /** Programas consultados numa base (pacotes Linux no OSV, programas Windows da tabela no NVD). */
  checkedPrograms: number;
  /** Programas sem como consultar (Windows fora da tabela, sistema sem suporte no OSV). */
  uncoveredPrograms: number;
  vulnerabilitiesFound: number;
  newFindings: number;
  existingFindings: number;
  /** B36: achados que as bases não devolvem mais (programa atualizado ou removido), fechados como Resolvida. */
  resolvedFindings: number;
  /** DT23: dos resolvidos, os de programa que continua instalado (versão fora da faixa). */
  resolvedByVersion: number;
  /** DT23: dos resolvidos, os de programa que não consta mais no inventário (remoção não confirmada). */
  resolvedMissing: number;
  /** CVEs sem nota CVSS 3.x em nenhuma base: não viram achado. */
  noCvss: number;
  /** DT17: CVEs sem versão corrigida publicada: não viram achado. */
  noFix: number;
  /** Consultas que ficaram para a próxima verificação (limite por verificação). */
  pending: number;
  /** Bases que não responderam nesta verificação. */
  failures: VulnerabilitySource[];
}

export interface StationListResponse {
  items: Station[];
  summary: {
    total: number;
    online: number;
    offline: number;
    offlineAfterSec: number;
    /**
     * DT37: achados das estações inscritas e das removidas (total e abertos); a soma das duas é o
     * que entra nos totais globais como achado de estação. Null quando o servidor não informa.
     */
    findings: {
      stations: { total: number; open: number };
      removedStations: { total: number; open: number };
    } | null;
  };
  /** DT37: estações removidas que deixaram achados; null quando o servidor não informa. */
  removedStations: RemovedStationFindings[] | null;
}

/** Estado do código de vínculo (#9), derivado pelo servidor; o código em si nunca volta. */
export type StationEnrollmentState = 'pending' | 'consumed' | 'expired' | 'unknown';

/** Dados que o Administrador informa ao emitir um código de vínculo para o instalador. */
export interface StationEnrollmentInput {
  name: string;
  host?: string;
  description?: string;
}

/** Resposta da emissão: o único momento em que o código aparece em claro. */
export interface StationEnrollmentCode {
  id: string;
  code: string;
  expiresAt: string;
}

/** Linha da lista de vínculos emitidos (sem o código nem o hash). */
export interface StationEnrollment {
  id: string;
  name: string;
  host: string | null;
  createdAt: string;
  expiresAt: string;
  state: StationEnrollmentState;
  /** Ativo-estação criado quando o agente usou o código (null enquanto pendente). */
  assetId: string | null;
}

export interface StationEnrollmentListResponse {
  items: StationEnrollment[];
  total: number;
}

// ---- Tokens da API externa (W03, US-014) ------------------------------------

/** Escopos de leitura da API externa (/api/v1), os mesmos do servidor. */
export type ApiTokenScope = 'vulnerabilidades' | 'ativos' | 'dashboard' | 'campanhas';

/** Estado do token, derivado pelo servidor; o token em si nunca volta na lista. */
export type ApiTokenState = 'active' | 'expired' | 'revoked' | 'unknown';

/** O que o Administrador informa ao gerar um token. */
export interface ApiTokenInput {
  description: string;
  scopes: ApiTokenScope[];
  validityDays: number;
}

/** Linha da lista de tokens (sem o token nem o hash). */
export interface ApiToken {
  id: string;
  description: string;
  scopes: ApiTokenScope[];
  /** Últimos 8 caracteres, para reconhecer o token. */
  lastChars: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  state: ApiTokenState;
}

/** Resposta da geração: o único momento em que o token aparece em claro. */
export interface ApiTokenIssued extends Omit<ApiToken, 'lastUsedAt' | 'revokedAt' | 'state'> {
  token: string;
}

export interface ApiTokenListResponse {
  items: ApiToken[];
  total: number;
}

/**
 * Por que a cadeia de hash quebrou: registro sem hash, conteúdo que não confere com o hash
 * gravado, ou elo (hash anterior) que não aponta para o registro anterior.
 */
export type AuditChainBreakReason = 'missing_hash' | 'content_altered' | 'broken_link' | 'unknown';

/** Resultado da verificação da cadeia de hash da trilha (GET /auditoria/integridade). */
export interface AuditIntegrity {
  intact: boolean;
  verifiedCount: number;
  /** Trava do banco ligada (UPDATE/DELETE/TRUNCATE recusados no AuditLog). */
  databaseLock: boolean;
  /** Primeiro registro que não confere; `null` com a cadeia íntegra. */
  firstBreak: { id: string; at: string; reason: AuditChainBreakReason } | null;
}

// ---- Infra / API ------------------------------------------------------------

export interface ApiError {
  status: number;
  code: string;
  message: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ApiEnvelope<T> {
  status: 'sucesso' | 'erro';
  mensagem?: string;
  dados: T;
  resumo?: Record<string, unknown>;
}

export type SortDirection = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  direction: SortDirection;
}

// ---- Alertas automáticos (W04, US-013) --------------------------------------

/** Tipos de evento de um alerta (CVSS_MINIMO, TAXA_CLIQUE, ARQUIVO_MALICIOSO, ESTACAO_OFFLINE na API). */
export const ALERT_EVENT_TYPES = ['cvss', 'clickRate', 'maliciousFile', 'stationOffline'] as const;
export type AlertEventType = (typeof ALERT_EVENT_TYPES)[number];

export interface AlertRule {
  id: string;
  name: string;
  eventType: AlertEventType;
  /** Nota CVSS mínima (0,1–10) ou taxa de clique mínima em % (1–100); `null` nos tipos sem limiar. */
  threshold: number | null;
  channel: 'email';
  active: boolean;
  createdAt: string;
  firings: number;
  lastFiredAt: string | null;
}

export interface AlertRuleInput {
  name: string;
  eventType: AlertEventType;
  threshold: number | null;
}

/** Situação do e-mail do disparo (o aviso no sino existe em todos os casos). */
export type AlertDelivery = 'pending' | 'sent' | 'failed' | 'skipped';

export interface AlertFiring {
  id: string;
  ruleId: string;
  ruleName: string;
  eventType: AlertEventType;
  title: string;
  /** Caminho do frontend com os detalhes (ex.: /vulnerabilities/:id). */
  link: string;
  createdAt: string;
  read: boolean;
  delivery: AlertDelivery;
}

export interface AlertFiringList {
  items: AlertFiring[];
  unread: number;
}
