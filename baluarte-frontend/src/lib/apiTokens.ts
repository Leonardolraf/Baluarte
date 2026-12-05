import type { ApiTokenScope, ApiTokenState } from '@/types';

// Rótulos da tela de integrações (W03, US-014). Os escopos são os do servidor
// (models/tokenApi.model.ts): todos de leitura, a API externa não escreve nada.

export const API_TOKEN_SCOPES: readonly ApiTokenScope[] = [
  'vulnerabilidades',
  'ativos',
  'dashboard',
  'campanhas',
];

export const API_TOKEN_SCOPE_LABEL: Record<ApiTokenScope, string> = {
  vulnerabilidades: 'Vulnerabilidades',
  ativos: 'Ativos',
  dashboard: 'Dashboard',
  campanhas: 'Campanhas',
};

export const API_TOKEN_SCOPE_HINT: Record<ApiTokenScope, string> = {
  vulnerabilidades: 'GET /api/v1/vulnerabilidades: achados com CVSS, filtros e paginação',
  ativos: 'GET /api/v1/ativos: ativos com nota de risco e última varredura',
  dashboard: 'GET /api/v1/dashboard: KPIs de risco técnico e humano',
  campanhas: 'GET /api/v1/campanhas: métricas agregadas, sem dado individual',
};

/** Validades oferecidas na tela (o servidor aceita de 1 a 365 dias). */
export const API_TOKEN_VALIDITY_OPTIONS = [30, 90, 180, 365] as const;
export const API_TOKEN_DEFAULT_VALIDITY = 90;

export const API_TOKEN_STATE_LABEL: Record<ApiTokenState, string> = {
  active: 'Ativo',
  expired: 'Expirado',
  revoked: 'Revogado',
  unknown: 'Desconhecido',
};

const NEUTRAL =
  'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-500/30';

export const API_TOKEN_STATE_CLASS: Record<ApiTokenState, string> = {
  active:
    'bg-green-50 text-green-700 ring-green-600/20 dark:bg-green-950/60 dark:text-green-300 dark:ring-green-500/30',
  expired: NEUTRAL,
  revoked: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-500/30',
  unknown: NEUTRAL,
};

/** Aviso exibido com o token recém-gerado (texto do DRS, US-014, cenário 1). */
export const API_TOKEN_SAVE_WARNING = 'Salve este token agora. Ele não será exibido novamente por segurança.';
/** Mensagem da revogação (DRS, US-014, cenário 4). */
export const API_TOKEN_REVOKED_MESSAGE =
  'Token revogado com sucesso. Integrações que o utilizavam deixarão de funcionar imediatamente.';
