import type { AlertFiring, AlertRule } from '@prisma/client';
import { z } from 'zod';
import { idRecurso, regra, texto, umDe } from '../utils/esquemas.js';

// Model dos alertas automaticos (W04, US-013): tipos de evento, limites e regras de entrada.

export type RegraAlerta = AlertRule;
export type DisparoAlerta = AlertFiring;

/**
 * Tipos de evento (espelham a CHECK da migration `20261205170000_alertas_automaticos`):
 *  - CVSS_MINIMO: achado novo (varredura ou cruzamento da estacao) com nota >= limiar;
 *  - TAXA_CLIQUE: campanha cuja taxa de clique (clicados / enviados) chega a >= limiar %;
 *  - ARQUIVO_MALICIOSO: analise de arquivo com AMEACA do ClamAV ou malware achado pelo agente
 *    na estacao (W02, WorkstationThreat) (sem limiar);
 *  - ESTACAO_OFFLINE: estacao que passou da janela de offline do painel (sem limiar).
 */
export const TIPOS_EVENTO_ALERTA = ['CVSS_MINIMO', 'TAXA_CLIQUE', 'ARQUIVO_MALICIOSO', 'ESTACAO_OFFLINE'] as const;
export type TipoEventoAlerta = (typeof TIPOS_EVENTO_ALERTA)[number];

/** Faixa aceita do limiar por tipo; `null` = o tipo nao usa limiar (a coluna fica nula). */
export const FAIXA_LIMIAR: Readonly<Record<TipoEventoAlerta, { min: number; max: number } | null>> = {
  CVSS_MINIMO: { min: 0.1, max: 10 },
  TAXA_CLIQUE: { min: 1, max: 100 },
  ARQUIVO_MALICIOSO: null,
  ESTACAO_OFFLINE: null,
};

/** Unico canal entregue (o DRS pede e-mail; o sino e o aviso dentro da plataforma). */
export const CANAIS_ALERTA = ['EMAIL'] as const;

export const NOME_ALERTA_MAX = 80;

/** Quantas regras cada usuario pode ter (reservado no banco antes de gravar, como o DT09). */
export const MAX_REGRAS_POR_USUARIO = 20;

/** Estados do envio do disparo (CHECK `AlertFiring_envio_check`). */
export const ENVIO_DISPARO = ['PENDENTE', 'ENVIADO', 'FALHOU', 'DISPENSADO'] as const;

/** Tentativas de envio de cada disparo antes de desistir (FALHOU). */
export const MAX_TENTATIVAS_ENVIO = 3;

/**
 * Janela do agrupamento: no maximo um e-mail de alerta por usuario a cada 15 min. O primeiro
 * disparo sai na hora; o que chega dentro da janela espera e sai junto no resumo seguinte.
 * Falha no envio tambem conta como tentativa (a nova tentativa respeita a mesma janela).
 */
export const JANELA_ENVIO_ALERTA_MS = 15 * 60 * 1000;

/** Disparos por e-mail (o resto continua pendente para o resumo seguinte). */
export const MAX_ITENS_POR_EMAIL = 50;

/** Quanto do passado a avaliacao olha: limita o custo (o que e mais velho ja foi avaliado). */
export const JANELA_AVALIACAO_DIAS = 30;

/** Leitura que avalia (sino, painel de estacoes, agente) avalia no maximo uma vez nesse intervalo. */
export const INTERVALO_MINIMO_AVALIACAO_MS = 30 * 1000;

/** Itens do sino. */
export const DISPAROS_NO_SINO = 20;

/** Mensagem do DRS (US-013, cenario 3) para limiar vazio ou fora da faixa. */
export const MSG_LIMIAR = 'Informe um valor numérico válido para o limiar.';

export const CADASTRO = [
  regra('nome', texto, 'Informe o nome do alerta', 'NOME_OBRIGATORIO'),
  regra('nome', z.string().trim().max(NOME_ALERTA_MAX), `O nome do alerta deve ter até ${NOME_ALERTA_MAX} caracteres`, 'NOME_INVALIDO'),
  regra('tipoEvento', umDe(TIPOS_EVENTO_ALERTA), 'Tipo de evento inválido', 'TIPO_EVENTO_INVALIDO'),
  regra('canal', z.unknown().refine((v) => v === undefined || v === null || v === 'EMAIL'), 'Canal de notificação inválido: use EMAIL', 'CANAL_INVALIDO'),
];

/** PATCH /alertas/:id: so liga e desliga a regra. */
export const ALTERACAO = [regra('ativo', z.boolean(), 'Informe se o alerta está ativo (verdadeiro ou falso)', 'ATIVO_INVALIDO')];

export const PARAMETRO_ID = [regra('id', idRecurso, 'Identificador de alerta inválido', 'ALERTA_ID_INVALIDO')];

/**
 * Limiar do tipo: numero (JSON) dentro da faixa, arredondado a uma casa; `null` para os tipos
 * sem limiar (o valor enviado e ignorado). `undefined` = invalido.
 */
export function limiarDoTipo(tipo: TipoEventoAlerta, valor: unknown): number | null | undefined {
  const faixa = FAIXA_LIMIAR[tipo];
  if (!faixa) return null;
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return undefined;
  const arredondado = Math.round(valor * 10) / 10;
  return arredondado >= faixa.min && arredondado <= faixa.max ? arredondado : undefined;
}

/** Regra como a API devolve. */
export interface RegraAlertaDto {
  id: string;
  nome: string;
  tipoEvento: TipoEventoAlerta;
  limiar: number | null;
  canal: string;
  ativo: boolean;
  criadoEm: Date;
  disparos: number;
  ultimoDisparoEm: Date | null;
}

/** Disparo como o sino recebe. */
export interface DisparoAlertaDto {
  id: string;
  regraId: string;
  nomeAlerta: string;
  tipoEvento: TipoEventoAlerta;
  titulo: string;
  link: string;
  criadoEm: Date;
  lido: boolean;
  envio: (typeof ENVIO_DISPARO)[number];
}
