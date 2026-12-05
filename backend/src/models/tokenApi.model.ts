import { z } from 'zod';
import { hashToken } from '../utils/tokens.js';
import { regra, seVeio, texto, type Regra } from '../utils/esquemas.js';

// W03 (US-014, RF15): token de acesso da API REST externa (/api/v1). O Administrador gera o
// token na tela de integracoes (descricao, escopos, validade); ele aparece UMA vez e o banco
// guarda so o hash SHA-256. O token e um JWT (como pede o DRS) com prefixo proprio, assinado com
// um HMAC derivado da chave privada do JWT (token.service#chaveDerivada; nunca a chave da sessao). Este model concentra o formato, os
// escopos, os limites e a validacao da emissao — nunca fala com o Prisma (isso e do repository).

/** Prefixo do token da API externa: separa do JWT da sessao e facilita achar token vazado. */
export const PREFIXO_TOKEN_API = 'blt_api_';

/** Rotulo da chave derivada (token.service#chaveDerivada) que assina o JWT do token. */
export const ROTULO_CHAVE_TOKEN_API = 'baluarte:token-api:v1';
/** `aud` e `iss` do JWT: o token de sessao nao tem nenhum dos dois. */
export const AUDIENCIA_TOKEN_API = 'baluarte-api-v1';
export const EMISSOR_TOKEN_API = 'baluarte';

/**
 * Escopos de leitura (a API externa nao escreve nada). A mesma lista da CHECK
 * `ApiToken_escopos_check` da migration 20261204130000_token_api_externa: mudar aqui exige
 * migration nova.
 */
export const ESCOPOS_API = ['vulnerabilidades', 'ativos', 'dashboard', 'campanhas'] as const;
export type EscopoApi = (typeof ESCOPOS_API)[number];

/** Validade do token, em dias (expiracao obrigatoria: nao ha token eterno). */
export const VALIDADE_MINIMA_DIAS = 1;
export const VALIDADE_MAXIMA_DIAS = 365;
export const VALIDADE_PADRAO_DIAS = 90;
export const DESCRICAO_MAXIMA = 100;

/** Tokens ativos (nao revogados e nao expirados) ao mesmo tempo. */
export const MAXIMO_TOKENS_ATIVOS = 20;

/** Janela dos limites da API externa (DT09: a vaga e reservada antes da leitura). */
export const JANELA_LIMITE_MS = 60_000;
/** Requisicoes por minuto de cada token; acima, 429 LIMITE_TOKEN_API. */
export const LIMITE_REQUISICOES_POR_MINUTO = 60;
/**
 * Tentativas recusadas (401) que entram na auditoria por minuto e por IP. A recusa e sempre
 * 401; acima do teto ela so deixa de virar registro, porque o AuditLog e so insercao (nada o
 * limpa) e um cliente sem token poderia enche-lo de proposito.
 */
export const LIMITE_RECUSAS_AUDITADAS_POR_MINUTO = 20;

/** Cabecalho Authorization acima disso nem e lido (um JWT do Baluarte tem ~350 caracteres). */
export const TAMANHO_MAXIMO_TOKEN = 2048;

/** Corpo do 401 da API externa, como o DRS (US-014, cenario 3) define. */
export const MENSAGEM_TOKEN_INVALIDO = 'Token inválido ou expirado.';
export const CODIGO_TOKEN_INVALIDO = 'TOKEN_API_INVALIDO';

/** Visao do dashboard entregue ao token: a dos operadores, so leitura (nunca a do Colaborador). */
export const PERFIL_DA_VISAO_API = 'Analista';

/** Ultimos 8 caracteres do token: o que a tela e a auditoria mostram (DRS, cenario 2). */
export function finalDoToken(token: string): string {
  return token.slice(-8);
}

/** Hash (SHA-256 hex) do token inteiro, com o prefixo: o que se grava e o que se procura. */
export function tokenApiHash(token: string): string {
  return hashToken(token);
}

/**
 * Final do token recebido de fora, so para a auditoria da recusa: ate 8 caracteres do alfabeto
 * de um JWT. Qualquer outra coisa (texto de ataque, controle) nao vai para a trilha.
 */
export function finalSeguro(bruto: string): string | null {
  const final = bruto.slice(-8);
  return /^[A-Za-z0-9_.-]{1,8}$/.test(final) ? final : null;
}

const escopos = z
  .array(z.enum(ESCOPOS_API))
  .min(1)
  .max(ESCOPOS_API.length)
  .refine((lista) => new Set(lista).size === lista.length);

const validadeDias = z.number().int().min(VALIDADE_MINIMA_DIAS).max(VALIDADE_MAXIMA_DIAS);

/** Entrada de POST /tokens-api. */
export const EMISSAO: Regra[] = [
  regra('descricao', texto.pipe(z.string().max(DESCRICAO_MAXIMA)), `Descrição inválida: use de 1 a ${DESCRICAO_MAXIMA} caracteres`, 'DESCRICAO_INVALIDA'),
  regra('escopos', escopos, `Escopos inválidos: escolha ao menos um entre ${ESCOPOS_API.join(', ')}, sem repetir`, 'ESCOPOS_INVALIDOS'),
  regra(
    'validadeDias',
    seVeio(validadeDias),
    `Validade inválida: use um inteiro de ${VALIDADE_MINIMA_DIAS} a ${VALIDADE_MAXIMA_DIAS} dias`,
    'VALIDADE_INVALIDA',
  ),
];

/** Estado derivado do token para a tela (nunca o token nem o hash saem). */
export type EstadoTokenApi = 'ativo' | 'expirado' | 'revogado';
export function estadoDoToken(t: { revogadoEm: Date | null; expiraEm: Date }, agora: Date = new Date()): EstadoTokenApi {
  if (t.revogadoEm) return 'revogado';
  return t.expiraEm > agora ? 'ativo' : 'expirado';
}

/** Motivo da recusa (so para a auditoria; a resposta e sempre a mesma, sem distinguir). */
export type MotivoRecusa = 'AUSENTE' | 'FORMATO' | 'ASSINATURA' | 'EXPIRADO' | 'DESCONHECIDO_OU_REVOGADO';
