import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import jwt from 'jsonwebtoken';
import type { TokenPayload } from '../models/auth.model.js';

// Emissao e verificacao do JWT da sessao, assinado com RS256 (W07, como pede o DRS).
// Quem usa isto: o middleware src/middlewares/auth.middleware.ts (exigeToken) e o
// auth.service (login, renovacao). O formato do payload (TokenPayload) fica em models/auth.model.ts.
//
// Chaves:
//  - a chave PRIVADA (RSA, >= 2048 bits) so existe no servidor: JWT_PRIVATE_KEY (PEM; aceita
//    `\n` literal, para caber numa linha do .env) ou JWT_PRIVATE_KEY_FILE (caminho do PEM).
//    No Docker, sem nenhuma das duas, o entrypoint gera uma no volume /data. Em producao, sem
//    chave valida a API nao sobe (validarChavesJwt). Em desenvolvimento, sem chave, usa uma
//    gerada em ~/.baluarte/jwt-dev.pem (fora do repositorio); em teste, uma efemera em memoria;
//  - a chave PUBLICA sai da privada; o `kid` do cabecalho e a impressao digital dela
//    (RFC 7638), entao trocar a chave troca o `kid` sem configuracao extra;
//  - rotacao: ao trocar a chave privada, as publicas antigas vao em JWT_CHAVES_PUBLICAS_ANTERIORES
//    (um ou mais PEM) ate os tokens antigos expirarem (30 min) e depois saem. A chave e lida uma
//    vez por valor das variaveis: trocar o CONTEUDO do arquivo de JWT_PRIVATE_KEY_FILE pede
//    reiniciar a API.
//
// Verificacao: so RS256, so com `kid` conhecido. `alg=none`, HS256 assinado com a chave publica
// como segredo (confusao de algoritmo) e `kid` desconhecido sao recusados.
//
// Transicao do HS256 (tokens emitidos antes do W07): com JWT_HS256_ACEITAR_ATE (data ISO-8601)
// no futuro e o JWT_SECRET antigo presente, um token HS256 ainda vale ate essa data, conferido SO
// com o JWT_SECRET e SO com HS256. Sem a variavel (o padrao), todo token HS256 e recusado e quem
// estava logado entra de novo. Em producao o prazo nao pode passar de 24 h da subida.

export type { TokenPayload };

/** Algoritmo unico aceito para os tokens novos. */
export const ALGORITMO = 'RS256';
const BITS_MINIMOS = 2048;
const PRAZO_MAXIMO_TRANSICAO_MS = 24 * 60 * 60 * 1000;

interface Chaves {
  privada: KeyObject;
  kid: string;
  /** kid -> chave publica aceita na verificacao (a atual e as anteriores). */
  publicas: Map<string, KeyObject>;
}

let cache: { origem: string; chaves: Chaves } | null = null;
let chaveDeTeste: KeyObject | null = null;

/** Le um PEM do ambiente, aceitando `\n` literal (valor de uma linha so no .env). */
function pemDoAmbiente(valor: string): string {
  return valor.includes('\\n') ? valor.replace(/\\n/g, '\n') : valor;
}

function exigirRsaForte(chave: KeyObject, nome: string): void {
  if (chave.asymmetricKeyType !== 'rsa') throw new Error(`${nome}: a chave do JWT precisa ser RSA (RS256).`);
  const bits = chave.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < BITS_MINIMOS) throw new Error(`${nome}: chave RSA de ${bits} bits; o mínimo é ${BITS_MINIMOS}.`);
}

/** Impressao digital RFC 7638 da chave publica RSA (base64url do SHA-256 de {e,kty,n}). */
export function kidDe(publica: KeyObject): string {
  const jwk = publica.export({ format: 'jwk' }) as { e: string; n: string };
  return createHash('sha256').update(JSON.stringify({ e: jwk.e, kty: 'RSA', n: jwk.n })).digest('base64url');
}

const CAMINHO_CHAVE_DEV = join(homedir(), '.baluarte', 'jwt-dev.pem');

/** Chave de desenvolvimento: criada uma vez fora do repositorio e reaproveitada nos reinicios do tsx watch. */
function chaveDeDesenvolvimento(): string {
  if (!existsSync(CAMINHO_CHAVE_DEV)) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: BITS_MINIMOS });
    mkdirSync(dirname(CAMINHO_CHAVE_DEV), { recursive: true });
    writeFileSync(CAMINHO_CHAVE_DEV, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    try { chmodSync(CAMINHO_CHAVE_DEV, 0o600); } catch { /* no Windows o modo POSIX nao vale */ }
  }
  return readFileSync(CAMINHO_CHAVE_DEV, 'utf8');
}

function pemDaChavePrivada(): { pem: string; nome: string } {
  const valor = process.env.JWT_PRIVATE_KEY?.trim();
  if (valor) return { pem: pemDoAmbiente(valor), nome: 'JWT_PRIVATE_KEY' };
  const arquivo = process.env.JWT_PRIVATE_KEY_FILE?.trim();
  if (arquivo) {
    if (!existsSync(arquivo)) throw new Error(`JWT_PRIVATE_KEY_FILE: arquivo não encontrado (${arquivo}).`);
    return { pem: readFileSync(arquivo, 'utf8'), nome: 'JWT_PRIVATE_KEY_FILE' };
  }
  const ambiente = process.env.NODE_ENV ?? '';
  if (ambiente === 'test') {
    chaveDeTeste ??= generateKeyPairSync('rsa', { modulusLength: BITS_MINIMOS }).privateKey;
    return { pem: chaveDeTeste.export({ type: 'pkcs8', format: 'pem' }) as string, nome: 'chave efêmera de teste' };
  }
  // Chave de desenvolvimento so com NODE_ENV vazio ou `development`: qualquer outro valor
  // (`production`, `Production`, `prod`, `staging`...) exige a chave explicita, para um deploy
  // com NODE_ENV escrito errado nao subir com uma chave que ninguem controla.
  if (ambiente === '' || ambiente === 'development') return { pem: chaveDeDesenvolvimento(), nome: CAMINHO_CHAVE_DEV };
  throw new Error(`JWT_PRIVATE_KEY (ou JWT_PRIVATE_KEY_FILE) é obrigatória em produção: chave privada RSA de 2048 bits ou mais (NODE_ENV=${ambiente}).`);
}

function publicasAnteriores(): KeyObject[] {
  const valor = process.env.JWT_CHAVES_PUBLICAS_ANTERIORES?.trim();
  if (!valor) return [];
  const blocos = pemDoAmbiente(valor).match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g);
  if (!blocos) throw new Error('JWT_CHAVES_PUBLICAS_ANTERIORES: nenhum bloco PEM "PUBLIC KEY" encontrado.');
  return blocos.map((pem) => {
    const chave = createPublicKey(pem);
    exigirRsaForte(chave, 'JWT_CHAVES_PUBLICAS_ANTERIORES');
    return chave;
  });
}

function carregar(): Chaves {
  const origem = [
    process.env.NODE_ENV,
    process.env.JWT_PRIVATE_KEY,
    process.env.JWT_PRIVATE_KEY_FILE,
    process.env.JWT_CHAVES_PUBLICAS_ANTERIORES,
  ].join('\u0000');
  if (cache?.origem === origem) return cache.chaves;

  const { pem, nome } = pemDaChavePrivada();
  let privada: KeyObject;
  try {
    privada = createPrivateKey(pem);
  } catch {
    // Nunca repassar a mensagem original: ela pode citar trechos do PEM.
    throw new Error(`${nome}: não é uma chave privada PEM válida.`);
  }
  exigirRsaForte(privada, nome);
  const publica = createPublicKey(privada);
  const kid = kidDe(publica);
  const publicas = new Map<string, KeyObject>([[kid, publica]]);
  for (const anterior of publicasAnteriores()) publicas.set(kidDe(anterior), anterior);

  const chaves = { privada, kid, publicas };
  cache = { origem, chaves };
  return chaves;
}

/** Prazo da transicao HS256, ou null se desligada. Lanca se a data for invalida. */
function prazoTransicaoHs256(): Date | null {
  const valor = process.env.JWT_HS256_ACEITAR_ATE?.trim();
  if (!valor) return null;
  const prazo = new Date(valor);
  if (Number.isNaN(prazo.getTime())) throw new Error('JWT_HS256_ACEITAR_ATE: data inválida (use ISO-8601, ex.: 2026-12-05T03:00:00Z).');
  return prazo;
}

function segredoHs256EmTransicao(): string | null {
  let prazo: Date | null;
  try { prazo = prazoTransicaoHs256(); } catch { return null; }
  const segredo = process.env.JWT_SECRET;
  if (!prazo || !segredo || Date.now() >= prazo.getTime()) return null;
  return segredo;
}

/**
 * Chave derivada da chave privada do JWT para outro uso (HMAC-SHA256 da chave privada em DER com
 * um rotulo fixo). O token da API externa (W03) e assinado com ela em HS256: a sessao so aceita
 * RS256 com `kid` conhecido, entao um token de API nunca passa como sessao, e o token de sessao
 * nao tem a assinatura HMAC; nao ha variavel de ambiente nova. Trocar a chave privada (rotacao do
 * W07) troca tambem esta chave: os tokens de API emitidos antes deixam de valer e precisam ser
 * gerados de novo (as chaves publicas anteriores nao servem para derivar um HMAC).
 */
export function chaveDerivada(rotulo: string): Buffer {
  const der = carregar().privada.export({ type: 'pkcs8', format: 'der' });
  return createHmac('sha256', der).update(rotulo).digest();
}

/**
 * Falha cedo se a chave do JWT nao servir. Chamar antes do listen() (e na funcao serverless).
 * Em producao: chave privada RSA >= 2048 bits obrigatoria; transicao HS256, se ligada, com
 * JWT_SECRET de 16+ caracteres e prazo de no maximo 24 h. Fora de producao avisa quando usa a
 * chave de desenvolvimento.
 */
export function validarChavesJwt(): void {
  const chaves = carregar();
  const producao = process.env.NODE_ENV === 'production';
  if (!process.env.JWT_PRIVATE_KEY?.trim() && !process.env.JWT_PRIVATE_KEY_FILE?.trim() && process.env.NODE_ENV !== 'test')
    console.warn(`[auth] JWT_PRIVATE_KEY não definida: usando a chave de desenvolvimento ${CAMINHO_CHAVE_DEV}.`);

  const prazo = prazoTransicaoHs256();
  // Prazo vencido e so resto de configuracao: nao impede a subida (o HS256 ja e recusado).
  if (prazo && prazo.getTime() > Date.now()) {
    const segredo = process.env.JWT_SECRET ?? '';
    if (producao && segredo.length < 16)
      throw new Error('JWT_HS256_ACEITAR_ATE exige o JWT_SECRET antigo (16+ caracteres) para conferir os tokens HS256.');
    if (producao && prazo.getTime() - Date.now() > PRAZO_MAXIMO_TRANSICAO_MS)
      throw new Error('JWT_HS256_ACEITAR_ATE: em produção o prazo da transição não pode passar de 24 h.');
    console.warn(`[auth] transição: tokens HS256 antigos aceitos até ${prazo.toISOString()}.`);
  }
  console.info(`[auth] JWT ${ALGORITMO}, kid ${chaves.kid} (${chaves.publicas.size} chave(s) pública(s) aceita(s)).`);
}

/** Chave publica atual e seu kid (para documentacao/diagnostico; nunca a privada). */
export function chavePublicaAtual(): { kid: string; pem: string } {
  const { kid, publicas } = carregar();
  return { kid, pem: publicas.get(kid)!.export({ type: 'spki', format: 'pem' }) as string };
}

// Sessao: o token vale 30 min e o frontend o renova enquanto a pessoa usa o sistema
// (POST /auth/renovar). Parado por 30 min, a sessao expira; e nenhuma renovacao passa
// de 8 h contadas do login, para uma sessao esquecida aberta nao durar para sempre.
export const SESSAO_MAXIMA_MS = 8 * 60 * 60 * 1000;

export function gerarToken(payload: TokenPayload): string {
  const { idUsuario, email, perfil } = payload;
  const inicioSessao = payload.inicioSessao ?? Math.floor(Date.now() / 1000);
  const { privada, kid } = carregar();
  return jwt.sign({ idUsuario, email, perfil, inicioSessao, emitidoEmMs: Date.now() }, privada, {
    algorithm: ALGORITMO,
    keyid: kid,
    expiresIn: '30m',
  });
}

/** Payload do token, ou null se o algoritmo, o kid, a assinatura, o formato ou a validade nao conferirem. */
export function verificarToken(token: string): TokenPayload | null {
  try {
    const decodificado = jwt.decode(token, { complete: true });
    // Sem `exp` numerico o token nao vale (o jsonwebtoken aceitaria um token eterno).
    if (!decodificado || typeof decodificado.payload !== 'object' || typeof decodificado.payload.exp !== 'number') return null;
    const { alg, kid } = decodificado.header;
    if (alg === ALGORITMO) {
      const chave = typeof kid === 'string' ? carregar().publicas.get(kid) : undefined;
      if (!chave) return null;
      return jwt.verify(token, chave, { algorithms: [ALGORITMO] }) as TokenPayload;
    }
    if (alg === 'HS256') {
      const segredo = segredoHs256EmTransicao();
      if (!segredo) return null;
      return jwt.verify(token, segredo, { algorithms: ['HS256'] }) as TokenPayload;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Token emitido antes do instante dado. Usa a emissao em milissegundos; tokens antigos,
 * sem ela, caem no `iat` (segundos, com 1 s de folga).
 */
export function emitidoAntes(payload: TokenPayload, instante: Date | null): boolean {
  if (instante === null) return false;
  if (typeof payload.emitidoEmMs === 'number') return payload.emitidoEmMs <= instante.getTime();
  return payload.iat !== undefined && payload.iat * 1000 < instante.getTime() - 1000;
}
