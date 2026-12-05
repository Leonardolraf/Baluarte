import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { falhar } from '../utils/resposta.js';
import { registrarAuditoria } from './auditoria.service.js';
import { chaveDerivada } from './token.service.js';
import {
  AUDIENCIA_TOKEN_API,
  EMISSOR_TOKEN_API,
  JANELA_LIMITE_MS,
  LIMITE_RECUSAS_AUDITADAS_POR_MINUTO,
  LIMITE_REQUISICOES_POR_MINUTO,
  MAXIMO_TOKENS_ATIVOS,
  PREFIXO_TOKEN_API,
  ROTULO_CHAVE_TOKEN_API,
  TAMANHO_MAXIMO_TOKEN,
  VALIDADE_PADRAO_DIAS,
  estadoDoToken,
  finalDoToken,
  finalSeguro,
  tokenApiHash,
  type EscopoApi,
  type MotivoRecusa,
} from '../models/tokenApi.model.js';
import * as repo from '../repositories/tokenApi.repository.js';

// W03 (US-014): tokens da API REST externa. Emissao, lista e revogacao (tela de integracoes,
// so Administrador) e a autenticacao das rotas /api/v1 (middlewares/tokenApi.middleware.ts).
// O token em claro so existe na resposta da emissao; o banco guarda o hash, que e a autoridade.

const DIA_MS = 24 * 60 * 60 * 1000;

function chave(): Buffer {
  return chaveDerivada(ROTULO_CHAVE_TOKEN_API);
}

/**
 * Gera um token (so Administrador): JWT HS256 com `jti` = id da linha, `aud`/`iss` proprios e
 * `exp` = validade escolhida, assinado com a chave derivada (nunca a da sessao). Devolve o token
 * UMA vez. `corpo` ja veio validado por EMISSAO. Mais de MAXIMO_TOKENS_ATIVOS ativos: 409.
 */
export async function emitir(autorId: string, corpo: Record<string, unknown>) {
  const descricao = String(corpo.descricao).trim();
  const escopos = [...(corpo.escopos as EscopoApi[])];
  const dias = typeof corpo.validadeDias === 'number' ? corpo.validadeDias : VALIDADE_PADRAO_DIAS;
  const id = randomUUID();
  // Segundos inteiros: o `exp` do JWT e o `expiraEm` do banco dizem o mesmo instante.
  const criadoEm = new Date(Math.floor(Date.now() / 1000) * 1000);
  const expiraEm = new Date(criadoEm.getTime() + dias * DIA_MS);
  const jwtAssinado = jwt.sign({ escopos }, chave(), {
    algorithm: 'HS256',
    audience: AUDIENCIA_TOKEN_API,
    issuer: EMISSOR_TOKEN_API,
    jwtid: id,
    notBefore: 0,
    expiresIn: dias * 24 * 60 * 60,
  });
  const token = PREFIXO_TOKEN_API + jwtAssinado;
  const finalToken = finalDoToken(token);
  const gravou = await repo.criarSeAbaixoDoTeto({
    id,
    tokenHash: tokenApiHash(token),
    finalToken,
    descricao,
    escopos,
    criadoPorId: autorId,
    criadoEm,
    expiraEm,
    maximo: MAXIMO_TOKENS_ATIVOS,
  });
  if (!gravou)
    falhar(409, `Limite de ${MAXIMO_TOKENS_ATIVOS} tokens ativos atingido: revogue um token antes de gerar outro`, 'LIMITE_TOKENS_ATIVOS');
  await registrarAuditoria(
    autorId,
    'CRIAR_TOKEN_API',
    `token=…${finalToken}; id=${id}; descrição=${descricao}; escopos=${escopos.join(',')}; expira=${expiraEm.toISOString()}`,
  );
  return { id, token, finalToken, descricao, escopos, criadoEm, expiraEm };
}

/** Lista da tela: estado derivado (ativo/expirado/revogado); nunca o token nem o hash. */
export async function listar(pagina: number, tamanho: number) {
  const { linhas, total } = await repo.listar(pagina, tamanho);
  const agora = new Date();
  return {
    lista: linhas.map((t) => ({ ...t, estado: estadoDoToken(t, agora) })),
    resumo: { total, pagina, tamanho },
  };
}

/** Revoga o token: 404 inexistente, 409 ja revogado. Vale para a proxima requisicao. */
export async function revogar(autorId: string, id: string): Promise<void> {
  const r = await repo.revogar(id, autorId, new Date());
  if (r.situacao !== 'ok')
    return r.situacao === 'nao_encontrado'
      ? falhar(404, 'Token não encontrado', 'TOKEN_API_NAO_ENCONTRADO')
      : falhar(409, 'Token já revogado', 'TOKEN_API_JA_REVOGADO');
  await registrarAuditoria(autorId, 'REVOGAR_TOKEN_API', `token=…${r.finalToken}; id=${id}; descrição=${r.descricao}`);
}

// ---- Autenticacao das rotas /api/v1 ------------------------------------------------------

/** Quem chamou: endpoint (metodo + caminho, sem query) e IP (req.ip, conforme TRUST_PROXY). */
export interface Origem {
  endpoint: string;
  ip: string;
}

export type ResultadoAutenticacao =
  | { situacao: 'ok'; id: string; escopos: string[] }
  | { situacao: 'invalido' }
  | { situacao: 'limite' };

/** Le o cabecalho Authorization e separa o token (ou o motivo de nao haver um utilizavel). */
function extrair(cabecalho: string | undefined): { token: string } | { motivo: MotivoRecusa; bruto: string } {
  const valor = cabecalho ?? '';
  const m = /^Bearer\s+(\S+)\s*$/i.exec(valor.length > TAMANHO_MAXIMO_TOKEN + 20 ? '' : valor);
  if (!m) return { motivo: 'AUSENTE', bruto: '' };
  const token = m[1];
  if (!token.startsWith(PREFIXO_TOKEN_API) || token.length > TAMANHO_MAXIMO_TOKEN) return { motivo: 'FORMATO', bruto: token };
  return { token };
}

/** Confere assinatura, algoritmo, audiencia, emissor e validade do JWT; devolve o jti. */
function verificarJwt(token: string): { jti: string } | { motivo: MotivoRecusa } {
  try {
    const p = jwt.verify(token.slice(PREFIXO_TOKEN_API.length), chave(), {
      algorithms: ['HS256'],
      audience: AUDIENCIA_TOKEN_API,
      issuer: EMISSOR_TOKEN_API,
    });
    if (typeof p !== 'object' || typeof p.jti !== 'string' || !p.jti) return { motivo: 'ASSINATURA' };
    return { jti: p.jti };
  } catch (e) {
    return { motivo: e instanceof jwt.TokenExpiredError ? 'EXPIRADO' : 'ASSINATURA' };
  }
}

/**
 * Autentica uma requisicao da API externa. Ordem: formato -> JWT -> banco (hash, revogacao,
 * validade e limite, numa reserva so, antes da leitura). Sucesso registra USAR_TOKEN_API com o
 * final do token, o endpoint e o IP (DRS, cenario 2; o instante e o do proprio registro).
 * Recusa registra TOKEN_API_RECUSADO com o motivo (cenario 3), ate o teto por IP.
 */
export async function autenticar(cabecalho: string | undefined, origem: Origem): Promise<ResultadoAutenticacao> {
  const extraido = extrair(cabecalho);
  if ('motivo' in extraido) return recusar(extraido.motivo, extraido.bruto, origem);
  const { token } = extraido;
  const verificado = verificarJwt(token);
  if ('motivo' in verificado) return recusar(verificado.motivo, token, origem);

  const r = await repo.reservarUso({
    hash: tokenApiHash(token),
    jti: verificado.jti,
    agora: new Date(),
    janelaMs: JANELA_LIMITE_MS,
    maximo: LIMITE_REQUISICOES_POR_MINUTO,
  });
  if (r.situacao === 'invalido') return recusar('DESCONHECIDO_OU_REVOGADO', token, origem);
  if (r.situacao === 'limite') return { situacao: 'limite' };
  await registrarAuditoria(null, 'USAR_TOKEN_API', `token=…${r.finalToken}; id=${r.id}; endpoint=${origem.endpoint}; ip=${origem.ip}`);
  return { situacao: 'ok', id: r.id, escopos: r.escopos };
}

async function recusar(motivo: MotivoRecusa, bruto: string, origem: Origem): Promise<ResultadoAutenticacao> {
  try {
    const auditar = await repo.reservarRecusa({
      ip: origem.ip,
      agora: new Date(),
      janelaMs: JANELA_LIMITE_MS,
      maximo: LIMITE_RECUSAS_AUDITADAS_POR_MINUTO,
    });
    if (auditar) {
      const final = bruto ? finalSeguro(bruto) : null;
      await registrarAuditoria(
        null,
        'TOKEN_API_RECUSADO',
        `motivo=${motivo}; token=${final ? `…${final}` : '(ausente)'}; endpoint=${origem.endpoint}; ip=${origem.ip}`,
      );
    }
  } catch (e) {
    // A trilha nunca derruba a recusa: o 401 sai de qualquer jeito.
    console.error('[token-api] falha ao registrar recusa', e);
  }
  return { situacao: 'invalido' };
}
