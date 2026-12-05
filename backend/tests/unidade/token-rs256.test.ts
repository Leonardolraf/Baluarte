// Testes de UNIDADE (sem banco) do JWT RS256 (W07): carga e validacao da chave na subida
// (validarChavesJwt), kid pela impressao digital RFC 7638, verificacao com algoritmo e kid
// fixados, rotacao por JWT_CHAVES_PUBLICAS_ANTERIORES e a janela de transicao do HS256.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = 'test';

const { gerarToken, kidDe, validarChavesJwt, verificarToken, chavePublicaAtual } = await import('../../src/services/token.service.js');

const VARIAVEIS = ['NODE_ENV', 'JWT_PRIVATE_KEY', 'JWT_PRIVATE_KEY_FILE', 'JWT_CHAVES_PUBLICAS_ANTERIORES', 'JWT_HS256_ACEITAR_ATE', 'JWT_SECRET'] as const;
let salvo: Record<string, string | undefined> = {};
beforeEach(() => {
  salvo = Object.fromEntries(VARIAVEIS.map((v) => [v, process.env[v]]));
  for (const v of VARIAVEIS) delete process.env[v];
  process.env.NODE_ENV = 'test';
});
afterEach(() => {
  for (const v of VARIAVEIS) {
    if (salvo[v] === undefined) delete process.env[v];
    else process.env[v] = salvo[v];
  }
});

const rsa = (bits = 2048) => generateKeyPairSync('rsa', { modulusLength: bits });
const pemPrivado = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'pem' }) as string;
const pemPublico = (k: KeyObject) => k.export({ type: 'spki', format: 'pem' }) as string;
const PAYLOAD = { idUsuario: 'u1', email: 'a@empresa.com', perfil: 'Analista' };

/** Silencia console.info/warn durante `fn` e devolve os avisos. */
function calado(fn: () => void): string[] {
  const avisos: string[] = [];
  const { info, warn } = console;
  console.info = () => {};
  console.warn = (m: string) => { avisos.push(String(m)); };
  try { fn(); } finally { console.info = info; console.warn = warn; }
  return avisos;
}

const CHAVE = rsa();

describe('kid (RFC 7638)', () => {
  it('é a impressão digital da chave pública: exemplo da própria RFC 7638 (seção 3.1)', () => {
    const jwk = {
      kty: 'RSA',
      e: 'AQAB',
      n: '0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw',
    };
    assert.equal(kidDe(createPublicKey({ key: jwk, format: 'jwk' })), 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs');
  });

  it('chaves diferentes têm kid diferente; a mesma chave, sempre o mesmo', () => {
    const outra = rsa();
    assert.equal(kidDe(CHAVE.publicKey), kidDe(createPublicKey(CHAVE.privateKey)));
    assert.notEqual(kidDe(CHAVE.publicKey), kidDe(outra.publicKey));
  });
});

describe('validarChavesJwt em produção', () => {
  beforeEach(() => { process.env.NODE_ENV = 'production'; });

  it('sem chave: recusa subir', () => {
    assert.throws(() => validarChavesJwt(), /JWT_PRIVATE_KEY.*obrigatória em produção/);
  });

  it('chave privada RSA de 2048 bits em PEM: sobe e anuncia o kid', () => {
    process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey);
    const infos: string[] = [];
    const { info } = console;
    console.info = (m: string) => { infos.push(m); };
    try { validarChavesJwt(); } finally { console.info = info; }
    assert.ok(infos.some((m) => m.includes(kidDe(CHAVE.publicKey))));
  });

  it('aceita o PEM numa linha só, com \\n literal (formato do .env)', () => {
    process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey).replace(/\n/g, '\\n');
    calado(() => validarChavesJwt());
    assert.equal(chavePublicaAtual().kid, kidDe(CHAVE.publicKey));
  });

  it('recusa PEM inválido sem repetir o conteúdo na mensagem', () => {
    process.env.JWT_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nNAO-E-CHAVE-segredo123\n-----END PRIVATE KEY-----';
    assert.throws(() => validarChavesJwt(), (e: Error) => /não é uma chave privada PEM válida/.test(e.message) && !e.message.includes('segredo123'));
  });

  it('recusa chave pública no lugar da privada, chave não RSA e RSA abaixo de 2048 bits', () => {
    process.env.JWT_PRIVATE_KEY = pemPublico(CHAVE.publicKey);
    assert.throws(() => validarChavesJwt(), /não é uma chave privada/);
    process.env.JWT_PRIVATE_KEY = pemPrivado(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey);
    assert.throws(() => validarChavesJwt(), /precisa ser RSA/);
    process.env.JWT_PRIVATE_KEY = pemPrivado(rsa(1024).privateKey);
    assert.throws(() => validarChavesJwt(), /1024 bits; o mínimo é 2048/);
  });

  it('JWT_PRIVATE_KEY_FILE: lê o arquivo; arquivo ausente recusa subir', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'jwt-'));
    try {
      const arquivo = join(pasta, 'jwt-private.pem');
      writeFileSync(arquivo, pemPrivado(CHAVE.privateKey));
      process.env.JWT_PRIVATE_KEY_FILE = arquivo;
      calado(() => validarChavesJwt());
      assert.equal(chavePublicaAtual().kid, kidDe(CHAVE.publicKey));
      process.env.JWT_PRIVATE_KEY_FILE = join(pasta, 'nao-existe.pem');
      assert.throws(() => validarChavesJwt(), /arquivo não encontrado/);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it('transição HS256: exige JWT_SECRET de 16+ caracteres, data válida e prazo de até 24 h', () => {
    process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey);
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() + 3600_000).toISOString();
    assert.throws(() => validarChavesJwt(), /JWT_SECRET antigo/);
    process.env.JWT_SECRET = 'segredo-antigo-de-producao';
    const avisos = calado(() => validarChavesJwt());
    assert.ok(avisos.some((m) => m.includes('tokens HS256 antigos aceitos até')));
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() + 25 * 3600_000).toISOString();
    assert.throws(() => validarChavesJwt(), /não pode passar de 24 h/);
    process.env.JWT_HS256_ACEITAR_ATE = 'semana que vem';
    assert.throws(() => validarChavesJwt(), /data inválida/);
  });

  it('transição com prazo vencido não impede a subida, mesmo sem o JWT_SECRET', () => {
    process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey);
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() - 60_000).toISOString();
    const avisos = calado(() => validarChavesJwt());
    assert.deepEqual(avisos, []);
  });

  it('NODE_ENV escrito de outro jeito (Production, prod, staging) também exige a chave: nada de chave de desenvolvimento', () => {
    for (const ambiente of ['Production', 'prod', 'staging']) {
      process.env.NODE_ENV = ambiente;
      assert.throws(() => validarChavesJwt(), /obrigatória em produção.*NODE_ENV=/, ambiente);
    }
  });

  it('chaves públicas anteriores: aceita PEM válido, recusa lixo e RSA fraca', () => {
    process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey);
    process.env.JWT_CHAVES_PUBLICAS_ANTERIORES = 'nada aqui';
    assert.throws(() => validarChavesJwt(), /nenhum bloco PEM/);
    process.env.JWT_CHAVES_PUBLICAS_ANTERIORES = pemPublico(rsa(1024).publicKey);
    assert.throws(() => validarChavesJwt(), /mínimo é 2048/);
    process.env.JWT_CHAVES_PUBLICAS_ANTERIORES = pemPublico(rsa().publicKey) + pemPublico(rsa().publicKey);
    calado(() => validarChavesJwt());
  });
});

describe('validarChavesJwt fora de produção', () => {
  it('em teste, sem chave, usa uma efêmera em memória sem avisar', () => {
    const avisos = calado(() => validarChavesJwt());
    assert.deepEqual(avisos, []);
    const t = gerarToken(PAYLOAD);
    assert.equal(verificarToken(t)?.idUsuario, 'u1');
  });
});

describe('verificarToken', () => {
  beforeEach(() => { process.env.JWT_PRIVATE_KEY = pemPrivado(CHAVE.privateKey); });
  const kid = () => kidDe(CHAVE.publicKey);

  it('aceita o token que ele mesmo emitiu', () => {
    assert.deepEqual(
      { ...verificarToken(gerarToken(PAYLOAD)), iat: 0, exp: 0, inicioSessao: 0, emitidoEmMs: 0 },
      { ...PAYLOAD, iat: 0, exp: 0, inicioSessao: 0, emitidoEmMs: 0 },
    );
  });

  it('recusa expirado, adulterado, lixo, kid desconhecido/ausente e outro algoritmo com a chave certa', () => {
    const casos = [
      jwt.sign({ ...PAYLOAD, exp: 1 }, CHAVE.privateKey, { algorithm: 'RS256', keyid: kid() }),
      gerarToken(PAYLOAD).replace(/\.[^.]+\./, `.${Buffer.from(JSON.stringify({ ...PAYLOAD, perfil: 'Administrador' })).toString('base64url')}.`),
      'abc.def.ghi',
      'nao-e-jwt',
      jwt.sign(PAYLOAD, CHAVE.privateKey, { algorithm: 'RS256', keyid: 'outro' }),
      jwt.sign(PAYLOAD, CHAVE.privateKey, { algorithm: 'RS256' }),
      jwt.sign(PAYLOAD, CHAVE.privateKey, { algorithm: 'RS384', keyid: kid() }),
      jwt.sign(PAYLOAD, CHAVE.privateKey, { algorithm: 'PS256', keyid: kid() }),
      jwt.sign(PAYLOAD, rsa().privateKey, { algorithm: 'RS256', keyid: kid() }),
      // Bem assinado, mas sem `exp`: seria eterno.
      jwt.sign(PAYLOAD, CHAVE.privateKey, { algorithm: 'RS256', keyid: kid() }),
    ];
    for (const [i, t] of casos.entries()) assert.equal(verificarToken(t), null, `caso ${i}`);
  });

  it('recusa alg=none e HS256 com a chave pública como segredo (com a transição ligada inclusive)', () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const corpo = b64({ ...PAYLOAD, exp: Math.floor(Date.now() / 1000) + 600 });
    const none = `${b64({ alg: 'none', kid: kid() })}.${corpo}.`;
    const dadosHs = `${b64({ alg: 'HS256', kid: kid() })}.${corpo}`;
    const confuso = `${dadosHs}.${createHmac('sha256', pemPublico(CHAVE.publicKey)).update(dadosHs).digest('base64url')}`;
    assert.equal(verificarToken(none), null);
    assert.equal(verificarToken(confuso), null);
    process.env.JWT_SECRET = 'segredo-antigo-de-teste';
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() + 3600_000).toISOString();
    assert.equal(verificarToken(none), null);
    assert.equal(verificarToken(confuso), null);
  });

  it('transição: HS256 com o JWT_SECRET só vale com o prazo no futuro e o segredo presente', () => {
    process.env.JWT_SECRET = 'segredo-antigo-de-teste';
    const antigo = jwt.sign(PAYLOAD, 'segredo-antigo-de-teste', { expiresIn: '30m' });
    assert.equal(verificarToken(antigo), null, 'sem a flag');
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() + 3600_000).toISOString();
    assert.equal(verificarToken(antigo)?.idUsuario, 'u1', 'dentro do prazo');
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() - 1).toISOString();
    assert.equal(verificarToken(antigo), null, 'prazo vencido');
    process.env.JWT_HS256_ACEITAR_ATE = 'invalida';
    assert.equal(verificarToken(antigo), null, 'data inválida');
    process.env.JWT_HS256_ACEITAR_ATE = new Date(Date.now() + 3600_000).toISOString();
    delete process.env.JWT_SECRET;
    assert.equal(verificarToken(antigo), null, 'sem JWT_SECRET');
    process.env.JWT_SECRET = 'segredo-antigo-de-teste';
    assert.equal(verificarToken(jwt.sign(PAYLOAD, 'segredo-antigo-de-teste')), null, 'HS256 sem exp');
  });

  it('rotação: o token da chave anterior vale enquanto a pública dela estiver listada', () => {
    const anterior = rsa();
    const antigo = jwt.sign(PAYLOAD, anterior.privateKey, { algorithm: 'RS256', keyid: kidDe(anterior.publicKey), expiresIn: '30m' });
    assert.equal(verificarToken(antigo), null, 'sem a pública anterior');
    process.env.JWT_CHAVES_PUBLICAS_ANTERIORES = pemPublico(anterior.publicKey).replace(/\n/g, '\\n');
    assert.equal(verificarToken(antigo)?.idUsuario, 'u1', 'com a pública anterior');
    // O token novo continua saindo com a chave atual.
    assert.equal(jwt.decode(gerarToken(PAYLOAD), { complete: true })!.header.kid, kidDe(CHAVE.publicKey));
  });
});
