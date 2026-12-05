import type { RBACRole, Severity } from '@/types';

export const ROLE_LABEL: Record<RBACRole, string> = {
  admin: 'Administrador',
  analyst: 'Analista',
  collaborator: 'Colaborador',
};

export const ROLE_DESCRIPTION: Record<RBACRole, string> = {
  admin: 'Acesso total: gerencia usuários, ativos, varreduras e campanhas.',
  analyst: 'Opera varreduras, vulnerabilidades e campanhas; não gerencia usuários.',
  collaborator: 'Acessa o dashboard, seus treinamentos e configurações pessoais.',
};

/** Tom visual usado pelo SeverityBadge quando exibe um perfil. */
export const ROLE_SEVERITY: Record<RBACRole, Severity> = {
  admin: 'high',
  analyst: 'info',
  collaborator: 'low',
};

/** Perfis autorizados por área de navegação (espelha a tabela de rotas). */
export const ROUTE_ROLES = {
  dashboard: ['admin', 'analyst', 'collaborator'],
  vulnerabilities: ['admin', 'analyst'],
  assets: ['admin', 'analyst'],
  /** GET /scans é restrito a Administrador/Analista no servidor (B02). */
  scans: ['admin', 'analyst'],
  campaigns: ['admin', 'analyst'],
  /** Estações monitoradas pelo agente osquery (B13): GET /estacoes só para Administrador/Analista. */
  stations: ['admin', 'analyst'],
  /** Alertas automáticos (W04, US-013): /alertas só para Administrador/Analista no servidor. */
  alerts: ['admin', 'analyst'],
  /** Código de vínculo do instalador (#9): POST/GET/DELETE /estacoes/vinculos só para Administrador. */
  stationEnrollment: ['admin'],
  /** Tokens da API externa (W03, US-014): /tokens-api só para Administrador. */
  integrations: ['admin'],
  /** Análise de arquivos (B05): aberta aos três perfis; o colaborador só vê as próprias análises. */
  files: ['admin', 'analyst', 'collaborator'],
  training: ['admin', 'analyst', 'collaborator'],
  /** Consolidado de quem concluiu treinamento: dado individual, restrito à gestão (RN-006). */
  trainings: ['admin', 'analyst'],
  users: ['admin'],
  /** Trilha de auditoria (GET /auditoria): só Administrador no servidor (RN-008). */
  audit: ['admin'],
  settings: ['admin', 'analyst', 'collaborator'],
  /** Aviso de monitoramento da estação (B18, LGPD): todo perfil lê e registra a própria ciência. */
  monitoring: ['admin', 'analyst', 'collaborator'],
} as const satisfies Record<string, readonly RBACRole[]>;

/** Lista de quem deu ciência do aviso de monitoramento (B18): GET /monitoramento/ciencias é só do Administrador. */
export const MONITORING_ACK_LIST_ROLES: readonly RBACRole[] = ['admin'];

/** Exportar o relatório de vulnerabilidades em PDF (B24): os perfis que leem a lista técnica no servidor. */
export const VULNERABILITY_REPORT_ROLES: readonly RBACRole[] = ['admin', 'analyst'];

/** Converte o rótulo do backend ("Administrador") para o identificador interno. */
export function roleFromLabel(label: string | null | undefined): RBACRole {
  const normalized = (label ?? '').trim().toLowerCase();
  if (normalized.startsWith('admin')) return 'admin';
  if (normalized.startsWith('anal')) return 'analyst';
  return 'collaborator';
}

export function roleToLabel(role: RBACRole): string {
  return ROLE_LABEL[role];
}

export function hasAnyRole(role: RBACRole | null | undefined, allowed: readonly RBACRole[]): boolean {
  return !!role && allowed.includes(role);
}
