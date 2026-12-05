import type {
  ApiTokenInput,
  ApiTokenIssued,
  ApiTokenListResponse,
  AccountLink,
  Asset,
  AssetInput,
  AuditFilters,
  AuditIntegrity,
  AuditListResponse,
  AuthUser,
  Campaign,
  CampaignFilters,
  CampaignInput,
  CampaignScheduleUpdate,
  CampaignReport,
  ChangePasswordInput,
  CreatedUser,
  DepartmentOption,
  EligibleRecipientsFilter,
  EligibleRecipientsResponse,
  TrainingOverview,
  DashboardMetrics,
  FileScanFilters,
  FileScanListResponse,
  ReceivedCampaignsResponse,
  FileScanOutcome,
  LoginCredentials,
  LoginResponse,
  MonitoringAcknowledgementFilters,
  MonitoringAcknowledgementListResponse,
  MonitoringAcknowledgementResult,
  MonitoringNotice,
  NotificationPreferences,
  AlertFiringList,
  AlertRule,
  AlertRuleInput,
  PhishingReportResult,
  PhishingSubmitResult,
  ScanConfig,
  ScanMode,
  ScanReport,
  SecurityPolicy,
  StationDetail,
  StationListResponse,
  StationEnrollmentCode,
  StationEnrollmentInput,
  StationEnrollmentListResponse,
  StationVerification,
  Training,
  User,
  UserInput,
  Vulnerability,
  VulnerabilityFilters,
  VulnerabilityListOptions,
  VulnerabilityListResponse,
  VulnerabilityReportFile,
  VulnerabilityStatus,
} from '@/types';

export interface ChangePasswordResult extends MessageResponse {
  /** Token novo: o anterior deixa de valer assim que a senha muda. */
  token: string;
}

export interface AnalyzeFileOptions {
  /** Progresso do envio (0–100). A análise em si começa quando chega a 100. */
  onProgress?: (percent: number) => void;
  /**
   * B23: id do destinatário na campanha (`ReceivedCampaign.id`) quando o arquivo é um anexo
   * suspeito recebido nela. Ausente = envio avulso.
   */
  campaignEventId?: string;
}

export interface MessageResponse {
  message: string;
  /**
   * Somente na camada mock: token de redefinição devolvido junto da resposta para
   * demonstrar o fluxo completo sem e-mail. A API real nunca o expõe ao cliente.
   */
  demoToken?: string;
}

/**
 * Contrato da API consumida pelas telas. Implementado por:
 *  - `@/mocks/api` (dados em memória, latência e falhas simuladas);
 *  - `@/services/api` (axios contra `VITE_API_BASE_URL`, com adapters).
 */
export interface BaluarteApi {
  // Autenticação
  login(credentials: LoginCredentials): Promise<LoginResponse>;
  me(): Promise<AuthUser>;
  requestPasswordReset(email: string): Promise<MessageResponse>;
  /** Conclui a redefinição com o token recebido (link do e-mail ou, em dev, console do servidor). */
  confirmPasswordReset(token: string, newPassword: string): Promise<MessageResponse>;
  /** Confere o link do e-mail antes de pedir a senha; rejeita token inválido ou expirado. */
  verifyAccountLink(token: string): Promise<AccountLink>;
  /** Troca a senha da sessão atual. O token anterior morre: use o devolvido aqui. */
  changePassword(input: ChangePasswordInput): Promise<ChangePasswordResult>;
  /** Encerra a sessão no servidor (invalida os tokens em todos os dispositivos). */
  logout(): Promise<void>;
  /** Estende a sessão enquanto há uso; falha com SESSAO_EXPIRADA no teto de horas. */
  renewSession(): Promise<string>;

  // Dashboard
  getDashboard(): Promise<DashboardMetrics>;

  // Ativos e varreduras
  listAssets(): Promise<Asset[]>;
  createAsset(input: AssetInput): Promise<Asset>;
  listScans(): Promise<ScanReport[]>;
  /** Uma varredura só, com o progresso (B26): a tela acompanha as que estão em curso. */
  getScan(id: string): Promise<ScanReport>;
  /** `mode: 'real'` (W01) só é aceito pelo servidor com o modo real ligado e o host autorizado. */
  startScan(assetId: string, mode?: ScanMode): Promise<ScanReport>;
  /** W01: o modo real está ligado? Para quais hosts? */
  getScanConfig(): Promise<ScanConfig>;
  /** W09: cancela a varredura em fila ou em andamento; devolve a varredura já cancelada. */
  cancelScan(id: string): Promise<ScanReport>;
  /** W09: nova varredura no mesmo ativo e modo de uma encerrada; devolve a nova (em fila). */
  repeatScan(id: string): Promise<ScanReport>;

  // Vulnerabilidades
  /** Uma página da lista, filtrada e ordenada no servidor; `summary` cobre o filtro inteiro. */
  listVulnerabilities(
    filters?: VulnerabilityFilters,
    options?: VulnerabilityListOptions,
  ): Promise<VulnerabilityListResponse>;
  getVulnerability(id: string): Promise<Vulnerability>;
  updateVulnerabilityStatus(id: string, status: VulnerabilityStatus, note?: string): Promise<Vulnerability>;
  /** Relatório em PDF com os mesmos filtros da lista (B24; registra a exportação na auditoria). */
  exportVulnerabilityReport(filters?: VulnerabilityFilters): Promise<VulnerabilityReportFile>;
  /** O mesmo relatório em Excel (.xlsx), com os mesmos filtros e a mesma auditoria. */
  exportVulnerabilityReportExcel(filters?: VulnerabilityFilters): Promise<VulnerabilityReportFile>;

  // Campanhas de phishing
  listCampaigns(filters?: CampaignFilters): Promise<Campaign[]>;
  getCampaignReport(id: string): Promise<CampaignReport>;
  createCampaign(input: CampaignInput): Promise<Campaign>;
  /** W05: remarca, renomeia ou troca o modelo da campanha agendada antes do disparo. */
  updateScheduledCampaign(id: string, update: CampaignScheduleUpdate): Promise<CampaignReport>;
  /** W05: cancela a campanha agendada antes do disparo (nenhum e-mail sai). */
  cancelScheduledCampaign(id: string): Promise<CampaignReport>;
  /**
   * Destinatários elegíveis de um ou mais departamentos (ou de todos) para preencher o
   * formulário de campanha (Administrador/Analista). O envio continua por `recipients` em
   * `createCampaign`, que o servidor confere de novo.
   */
  listEligibleRecipients(filter: EligibleRecipientsFilter): Promise<EligibleRecipientsResponse>;

  // Treinamento
  /** Consolidado de quem concluiu treinamento (uma requisição, calculada no servidor). */
  getTrainingOverview(): Promise<TrainingOverview>;
  getTraining(id: string): Promise<Training>;
  completeTraining(id: string): Promise<Training>;
  /** Link público do e-mail da campanha (/t/:token): abre o treinamento e registra o clique. */
  getTrainingByLink(token: string): Promise<Training>;
  completeTrainingByLink(token: string): Promise<Training>;
  /** Rodapé do e-mail simulado (/t/:token/reportar): registra o reporte; idempotente. */
  reportPhishing(token: string): Promise<PhishingReportResult>;
  /**
   * Página de login falsa (/t/:token/acesso, #7): registra SÓ o evento da submissão (idempotente).
   * Nenhum valor dos campos — nunca a senha — é enviado ao servidor.
   */
  submitPhishingCredentials(token: string): Promise<PhishingSubmitResult>;

  // Usuários (RBAC)
  listUsers(): Promise<User[]>;
  getUser(id: string): Promise<User>;
  createUser(input: UserInput): Promise<CreatedUser>;
  /** Reenvia o convite de uma conta Pendente. */
  resendInvite(id: string): Promise<MessageResponse>;
  /** Dispara o e-mail de redefinição de senha de uma conta Ativa (ação do administrador). */
  sendPasswordReset(id: string): Promise<MessageResponse>;
  updateUser(id: string, input: Partial<UserInput>): Promise<User>;
  deleteUser(id: string): Promise<void>;
  /** Nomes dos departamentos cadastrados (opções do cadastro de usuário). */
  listDepartments(): Promise<string[]>;
  /** Departamentos com id e número de usuários (filtro de destinatários da campanha). */
  listDepartmentOptions(): Promise<DepartmentOption[]>;

  // Análise de arquivos (B04/B05)
  /** Envia um arquivo (multipart, campo `arquivo`) para o antivírus. O servidor descarta o arquivo. */
  analyzeFile(file: File, options?: AnalyzeFileOptions): Promise<FileScanOutcome>;
  /**
   * Análises anteriores, mais recente primeiro, filtradas por resultado e paginadas no servidor
   * (B17). Colaborador só recebe as próprias.
   */
  listFileScans(filters?: FileScanFilters): Promise<FileScanListResponse>;
  /**
   * Campanhas que o próprio usuário recebeu, para ligar um anexo suspeito a uma delas (B23).
   * Com `link` (token do e-mail), `selected` traz a campanha desse link, se for dele.
   */
  listReceivedCampaigns(link?: string): Promise<ReceivedCampaignsResponse>;

  // Auditoria (só Administrador)
  /** Trilha de auditoria filtrada e paginada no servidor, mais recente primeiro. */
  listAuditLog(filters?: AuditFilters): Promise<AuditListResponse>;
  /** Recalcula a cadeia de hash da trilha e aponta o primeiro registro que não confere. */
  verifyAuditIntegrity(): Promise<AuditIntegrity>;

  // Estações monitoradas (B13): só Administrador e Analista
  /** Estações inscritas pelo agente, com status online/offline e o total de cada um. */
  listStations(): Promise<StationListResponse>;
  /** Detalhe com os programas instalados e as portas abertas. */
  getStation(id: string): Promise<StationDetail>;
  /** Cruza o inventário com as bases públicas de vulnerabilidades agora (B14). */
  verifyStation(id: string): Promise<StationVerification>;

  // Código de vínculo do instalador do agente (#9): só Administrador
  /** Emite um código de uso único (24 h); é a única resposta que traz o código em claro. */
  createStationEnrollment(input: StationEnrollmentInput): Promise<StationEnrollmentCode>;
  /** Códigos emitidos, mais recentes primeiro, com o estado (pendente/usado/expirado). */
  listStationEnrollments(): Promise<StationEnrollmentListResponse>;
  /** Revoga um código pendente (409 se a estação já o usou). */
  revokeStationEnrollment(id: string): Promise<void>;

  // Tokens da API externa (W03, US-014): só Administrador
  /** Gera um token; é a única resposta que traz o token em claro. */
  createApiToken(input: ApiTokenInput): Promise<ApiTokenIssued>;
  /** Tokens gerados, mais recentes primeiro, com o estado (ativo/expirado/revogado). */
  listApiTokens(): Promise<ApiTokenListResponse>;
  /** Revoga o token na hora (409 se já estava revogado). */
  revokeApiToken(id: string): Promise<void>;

  // Aviso de monitoramento da estação (B18, LGPD)
  /** Texto em vigor (servido pela API), a versão e a ciência do usuário atual nela. Qualquer perfil. */
  getMonitoringNotice(): Promise<MonitoringNotice>;
  /** Registra "Li e estou ciente" da versão lida; idempotente. 409 se o texto mudou nesse meio-tempo. */
  acknowledgeMonitoringNotice(version: string): Promise<MonitoringAcknowledgementResult>;
  /** Quem deu ciência de qual versão, paginado no servidor. Só Administrador. */
  listMonitoringAcknowledgements(
    filters?: MonitoringAcknowledgementFilters,
  ): Promise<MonitoringAcknowledgementListResponse>;

  // Alertas automáticos (W04, US-013): regras do próprio usuário e o sino. Admin/Analista.
  listAlertRules(): Promise<AlertRule[]>;
  createAlertRule(input: AlertRuleInput): Promise<AlertRule>;
  setAlertRuleActive(id: string, active: boolean): Promise<AlertRule>;
  deleteAlertRule(id: string): Promise<void>;
  listAlertFirings(): Promise<AlertFiringList>;
  markAlertFiringsRead(): Promise<void>;

  // Configurações
  getNotificationPreferences(): Promise<NotificationPreferences>;
  updateNotificationPreferences(prefs: NotificationPreferences): Promise<NotificationPreferences>;
  getSecurityPolicy(): Promise<SecurityPolicy>;
}
