import type { VulnerabilityOrigin } from '@/types';

/**
 * DT37: origem do achado. As três somam o total de vulnerabilidades; as de estação removida não
 * aparecem em nenhuma estação inscrita, então precisam de um filtro próprio para serem abertas.
 */
export const ORIGIN_OPTIONS: ReadonlyArray<{ value: VulnerabilityOrigin; label: string }> = [
  { value: 'scanner', label: 'Varredura de ativo' },
  { value: 'station', label: 'Estação inscrita' },
  { value: 'removed_station', label: 'Estação removida' },
];

/** Parâmetro da URL da lista (`/vulnerabilities?origem=`), com os valores da API. */
export const ORIGIN_PARAM = 'origem';

const PARAM_TO_ORIGIN: Record<string, VulnerabilityOrigin> = {
  scanner: 'scanner',
  estacao: 'station',
  'estacao-removida': 'removed_station',
};

/** Valor de `?origem=` → origem da tela; desconhecido vira "todas" (nunca um filtro silencioso). */
export function originFromParam(value: string | null): VulnerabilityOrigin | 'all' {
  return (value && PARAM_TO_ORIGIN[value]) || 'all';
}

/** Link para a lista filtrada por origem. */
export function originHref(origin: VulnerabilityOrigin): string {
  const param = Object.entries(PARAM_TO_ORIGIN).find(([, o]) => o === origin)![0];
  return `/vulnerabilities?${ORIGIN_PARAM}=${param}`;
}
