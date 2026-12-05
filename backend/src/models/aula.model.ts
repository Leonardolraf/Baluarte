import type { Aula as AulaPrisma } from '@prisma/client';
import { z } from 'zod';
import { email, idRecurso, opcional, regra, texto } from '../utils/esquemas.js';

// Model da plataforma publica de videoaulas (#12): tipos, limites (os mesmos das CHECKs da
// migration 20261205130000_videoaulas), a leitura da URL do video e as regras de entrada.
//
// Sem upload: a aula guarda so a URL de um video hospedado fora da API (YouTube ou Vimeo em
// modo embed, ou um arquivo .mp4/.webm servido por HTTPS). Receber video pela API abriria outra
// superficie grande (armazenamento, limite de tamanho, antivirus, transcodificacao, CDN).

export type Aula = AulaPrisma;

export const TITULO_MAX = 120;
export const DESCRICAO_MAX = 2000;
export const URL_MAX = 500;
export const FONTE_MAX = 300;
export const ORDEM_MAX = 10000;
export const NOME_ALUNO_MAX = 100;

/** Janela e limites do cadastro aberto (reserva antes da operacao, DT09). */
export const JANELA_CADASTRO_MS = 60 * 60 * 1000;
export const CADASTROS_POR_EMAIL_NA_JANELA = 3;
export const CADASTROS_NA_JANELA_PADRAO = 50;

/** Teto global de cadastros por hora: `AULAS_CADASTROS_POR_HORA` (inteiro de 1 a 10000) ou 50. */
export function cadastrosNaJanela(): number {
  const n = Number(process.env.AULAS_CADASTROS_POR_HORA);
  return Number.isInteger(n) && n >= 1 && n <= 10000 ? n : CADASTROS_NA_JANELA_PADRAO;
}

/** Cadastro aberto ligado, a menos que `AULAS_CADASTRO_ABERTO=0` (lido a cada pedido). */
export function cadastroAberto(): boolean {
  return process.env.AULAS_CADASTRO_ABERTO !== '0';
}

export type TipoVideo = 'youtube' | 'vimeo' | 'arquivo';

/** Video como a API devolve: o tipo e a URL ja pronta para o player (embed ou arquivo). */
export interface VideoAula {
  tipo: TipoVideo;
  url: string;
}

const ID_YOUTUBE = /^[A-Za-z0-9_-]{11}$/;
const ID_VIMEO = /^\d{1,12}$/;
const HOSTS_YOUTUBE = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);
const HOSTS_VIMEO = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

/**
 * Le a URL do video e devolve a forma canonica do player, ou null se nao for aceita. Aceita:
 * YouTube (`watch?v=`, `youtu.be/`, `/embed/`, `/shorts/`) -> `youtube-nocookie.com/embed/<id>`;
 * Vimeo (`vimeo.com/<id>`, `player.vimeo.com/video/<id>`) -> `player.vimeo.com/video/<id>`;
 * arquivo estatico `https://.../*.mp4|.webm`. So https, sem usuario/senha na URL, sem porta.
 * O frontend nunca monta iframe com URL livre: usa so o que sai daqui.
 */
export function lerVideo(bruta: string): VideoAula | null {
  let u: URL;
  try {
    u = new URL(bruta.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  const partes = u.pathname.split('/').filter(Boolean);
  if (HOSTS_YOUTUBE.has(host)) {
    const id = partes[0] === 'watch' ? u.searchParams.get('v') : ['embed', 'shorts'].includes(partes[0]) ? partes[1] : null;
    return id && ID_YOUTUBE.test(id) && partes.length <= 2 ? { tipo: 'youtube', url: `https://www.youtube-nocookie.com/embed/${id}` } : null;
  }
  if (host === 'youtu.be') {
    return partes.length === 1 && ID_YOUTUBE.test(partes[0]) ? { tipo: 'youtube', url: `https://www.youtube-nocookie.com/embed/${partes[0]}` } : null;
  }
  if (HOSTS_VIMEO.has(host)) {
    const id = host === 'player.vimeo.com' ? (partes[0] === 'video' && partes.length === 2 ? partes[1] : null) : partes.length === 1 ? partes[0] : null;
    return id && ID_VIMEO.test(id) ? { tipo: 'vimeo', url: `https://player.vimeo.com/video/${id}` } : null;
  }
  if (/\.(mp4|webm)$/i.test(u.pathname) && !u.search && !u.hash) return { tipo: 'arquivo', url: u.toString() };
  return null;
}

/** Aula como a API devolve, com o progresso de quem pediu. */
export interface AulaDto {
  id: string;
  titulo: string;
  descricao: string;
  video: VideoAula;
  fonte: string | null;
  ordem: number;
  concluida: boolean;
  concluidaEm: string | null;
}

/** Uma aula do banco com a conclusao (ou nao) de quem pediu. */
export function paraDto(a: Aula, concluidaEm: Date | null): AulaDto {
  // A URL gravada ja passou por lerVideo na escrita; se alguem gravar outra coisa por SQL, o
  // player recebe o arquivo como link simples, nunca um iframe arbitrario.
  const video = lerVideo(a.videoUrl) ?? { tipo: 'arquivo' as const, url: a.videoUrl };
  return {
    id: a.id,
    titulo: a.titulo,
    descricao: a.descricao,
    video,
    fonte: a.fonte,
    ordem: a.ordem,
    concluida: concluidaEm !== null,
    concluidaEm: concluidaEm?.toISOString() ?? null,
  };
}

// ---- Regras de entrada ---------------------------------------------------------

const textoAte = (max: number) => z.string().trim().min(1).max(max);
const videoValido = z.string().max(URL_MAX).refine((v) => lerVideo(v) !== null);
const ordemValida = z.number().int().min(1).max(ORDEM_MAX);
/** Fonte opcional: ausente/null/vazia (sem fonte) ou texto de ate 300 caracteres. */
const fonteValida = z.union([z.null(), z.literal(''), textoAte(FONTE_MAX)]).optional();

const R_TITULO = [
  regra('titulo', texto, 'Título é obrigatório', 'TITULO_OBRIGATORIO'),
  regra('titulo', textoAte(TITULO_MAX), `Título deve ter até ${TITULO_MAX} caracteres`, 'TITULO_INVALIDO'),
];
const R_DESCRICAO = [
  regra('descricao', texto, 'Descrição é obrigatória', 'DESCRICAO_OBRIGATORIA'),
  regra('descricao', textoAte(DESCRICAO_MAX), `Descrição deve ter até ${DESCRICAO_MAX} caracteres`, 'DESCRICAO_INVALIDA'),
];
const R_VIDEO = [
  regra('videoUrl', texto, 'URL do vídeo é obrigatória', 'VIDEO_OBRIGATORIO'),
  regra(
    'videoUrl',
    videoValido,
    'URL do vídeo inválida: use um link https do YouTube, do Vimeo ou de um arquivo .mp4/.webm',
    'VIDEO_INVALIDO',
  ),
];
const R_ORDEM = regra('ordem', ordemValida, `Ordem deve ser um inteiro de 1 a ${ORDEM_MAX}`, 'ORDEM_INVALIDA');
const R_FONTE = regra('fonte', fonteValida, `Fonte deve ter até ${FONTE_MAX} caracteres`, 'FONTE_INVALIDA');

export const CADASTRO = [...R_TITULO, ...R_DESCRICAO, ...R_VIDEO, R_ORDEM, R_FONTE];
export const ALTERACAO = [...R_TITULO, ...R_DESCRICAO, ...R_VIDEO, R_ORDEM].map(opcional).concat(R_FONTE);
export const CAMPOS_ALTERACAO = ['titulo', 'descricao', 'videoUrl', 'ordem', 'fonte'] as const;

export const PARAMETRO_ID = [regra('id', idRecurso, 'Id de aula inválido', 'AULA_ID_INVALIDO')];

/**
 * Cadastro aberto: so nome e e-mail. NAO existe campo de perfil nem de senha: o perfil e sempre
 * Aluno (o service nunca le outro campo do corpo, contra mass assignment) e a senha e criada pelo
 * link de confirmacao enviado ao e-mail.
 */
export const CADASTRO_ALUNO = [
  regra('nome', texto, 'Nome é obrigatório', 'NOME_OBRIGATORIO'),
  regra('nome', textoAte(NOME_ALUNO_MAX), `Nome deve ter até ${NOME_ALUNO_MAX} caracteres`, 'NOME_INVALIDO'),
  regra('email', email, 'Formato de e-mail inválido', 'EMAIL_INVALIDO'),
];
