import type { AlertEventType, AlertRule } from '@/types';
import { formatCvss } from '@/lib/format';

// Rótulos e regras de exibição dos alertas automáticos (W04, US-013). A faixa do limiar espelha
// FAIXA_LIMIAR do servidor (models/alerta.model.ts): o formulário avisa antes, quem recusa é a API.

export const ALERT_EVENT_LABEL: Record<AlertEventType, string> = {
  cvss: 'Vulnerabilidade com CVSS ≥ X',
  clickRate: 'Taxa de clique em phishing ≥ Y%',
  maliciousFile: 'Arquivo malicioso detectado',
  stationOffline: 'Estação offline',
};

export const ALERT_EVENT_HINT: Record<AlertEventType, string> = {
  cvss: 'Dispara para cada achado novo (varredura ou estação) com nota CVSS igual ou acima do valor.',
  clickRate: 'Dispara uma vez por campanha quando a taxa de clique chega ao valor (em %).',
  maliciousFile: 'Dispara uma vez por arquivo (SHA-256) quando o antivírus encontra ameaça.',
  stationOffline: 'Dispara quando uma estação fica sem contato além da janela do painel de estações.',
};

export const ALERT_THRESHOLD_RANGE: Record<
  AlertEventType,
  { min: number; max: number; step: number; unit: string } | null
> = {
  cvss: { min: 0.1, max: 10, step: 0.1, unit: 'CVSS' },
  clickRate: { min: 1, max: 100, step: 1, unit: '%' },
  maliciousFile: null,
  stationOffline: null,
};

/** Mensagem do DRS (US-013, cenário 3), a mesma do servidor. */
export const ALERT_THRESHOLD_MESSAGE = 'Informe um valor numérico válido para o limiar.';

/** Condição legível da regra (ex.: "CVSS ≥ 9.0", "Taxa de clique ≥ 30%"). */
export function alertCondition(rule: Pick<AlertRule, 'eventType' | 'threshold'>): string {
  switch (rule.eventType) {
    case 'cvss':
      return `CVSS ≥ ${formatCvss(rule.threshold ?? 0)}`;
    case 'clickRate':
      return `Taxa de clique ≥ ${rule.threshold ?? 0}%`;
    case 'maliciousFile':
      return 'Arquivo malicioso detectado';
    default:
      return 'Estação offline';
  }
}

/** Valida o limiar digitado; devolve o número ou a mensagem de erro. */
export function parseAlertThreshold(eventType: AlertEventType, raw: string): number | null | string {
  const range = ALERT_THRESHOLD_RANGE[eventType];
  if (!range) return null;
  const text = raw.trim().replace(',', '.');
  if (!text) return ALERT_THRESHOLD_MESSAGE;
  const value = Number(text);
  if (!Number.isFinite(value)) return ALERT_THRESHOLD_MESSAGE;
  const rounded = Math.round(value * 10) / 10;
  return rounded >= range.min && rounded <= range.max ? rounded : ALERT_THRESHOLD_MESSAGE;
}
