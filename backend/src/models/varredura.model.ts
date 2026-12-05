import type { Scan } from '@prisma/client';
import { idRecurso, opcional, preenchido, regra, umDe } from '../utils/esquemas.js';
import { MODOS_VARREDURA } from './varreduraReal.model.js';
import type { STATUS_VARREDURA } from './dominio.model.js';

// Model de varredura: tipo do dominio, estados do ciclo simulado e regra de entrada (zod).

/** Varredura como esta no banco (tabela Scan). */
export type Varredura = Scan;

/**
 * Estados da varredura: EM_FILA -> EM_ANDAMENTO -> CONCLUIDA; a real (W01) tambem pode terminar em
 * FALHOU, e qualquer uma em curso pode ser CANCELADA (W09).
 */
export type StatusVarredura = (typeof STATUS_VARREDURA)[number];

/**
 * POST /scans: `ativoId` (contrato N2 AT1) e, aditivo, `modo` opcional (SIMULADO, o padrao, ou
 * REAL, W01). A regra do contrato vem primeiro; a resposta nao muda (sempre EM_FILA).
 */
export const INICIO = [
  regra('ativoId', preenchido, 'ativoId é obrigatório', 'ATIVO_OBRIGATORIO'),
  opcional(regra('modo', umDe(MODOS_VARREDURA), 'modo deve ser SIMULADO ou REAL', 'MODO_INVALIDO')),
];

/** Parametro de caminho de GET /scans/:id (B26) e de POST /scans/:id/cancelar|repetir (W09). */
export const CONSULTA = [regra('id', idRecurso, 'Identificador de varredura inválido', 'VARREDURA_ID_INVALIDO')];
