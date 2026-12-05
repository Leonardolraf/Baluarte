// Testes de UNIDADE (sem banco) do W03 (US-014): regras do token da API externa no model, a
// separacao entre a chave do token e a da sessao, a introspeccao do router (toda rota /v1 usa o
// token de API com escopo e nenhuma outra usa) e o OpenAPI (toda rota /v1 documentada, escopos
// iguais aos da migration).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = 'test';

const modelo = await import('../../src/models/tokenApi.model.js');
const { chaveDerivada, gerarToken, verificarToken } = await import('../../src/services/token.service.js');
const { exigeTokenApi } = await import('../../src/middlewares/tokenApi.middleware.js');
const { exigeSessao, exigeToken } = await import('../../src/middlewares/auth.middleware.js');
const { apiRouter } = await import('../../src/routes/index.js');
const { validar } = await import('../../src/utils/esquemas.js');
const { ErroNegocio } = await import('../../src/utils/resposta.js');

const raiz = (caminho: string) => fileURLToPath(new URL(`../../../${caminho}`, import.meta.url));

describe('model do token da API externa', () => {
  it('estado derivado: revogado vence; senão ativo até a expiração', () => {
    const agora = new Date('2026-12-04T12:00:00Z');
    const depois = new Date('2026-12-05T12:00:00Z');
    const antes = new Date('2026-12-03T12:00:00Z');
    assert.equal(modelo.estadoDoToken({ revogadoEm: null, expiraEm: depois }, agora), 'ativo');
    assert.equal(modelo.estadoDoToken({ revogadoEm: null, expiraEm: antes }, agora), 'expirado');
    assert.equal(modelo.estadoDoToken({ revogadoEm: null, expiraEm: agora }, agora), 'expirado', 'no instante exato já expirou');
    assert.equal(modelo.estadoDoToken({ revogadoEm: antes, expiraEm: depois }, agora), 'revogado');
  });

  it('final do token: os 8 últimos; o final de fora só entra na auditoria se for do alfabeto do JWT', () => {
    assert.equal(modelo.finalDoToken('blt_api_aaaa.bbbb.cccc12345678'), '12345678');
    assert.equal(modelo.finalSeguro('blt_api_x.y.zAb-_9.Z1'), 'Ab-_9.Z1');
    assert.equal(modelo.finalSeguro('abc'), 'abc');
    assert.equal(modelo.finalSeguro("x'; DROP--"), null);
    assert.equal(modelo.finalSeguro('<script>a'), null);
    assert.equal(modelo.finalSeguro('quebra\nlinha'), null);
  });

  it('hash: SHA-256 hex do token inteiro', () => {
    assert.match(modelo.tokenApiHash('blt_api_x'), /^[0-9a-f]{64}$/);
    assert.notEqual(modelo.tokenApiHash('blt_api_x'), modelo.tokenApiHash('blt_api_y'));
  });

  it('EMISSAO: aceita o mínimo e recusa o resto na ordem declarada', () => {
    const erroDe = (corpo: unknown) => {
      try {
        validar(corpo, modelo.EMISSAO);
        return 'ok';
      } catch (e) {
        assert.ok(e instanceof ErroNegocio);
        return e.codigo;
      }
    };
    assert.equal(erroDe({ descricao: 'SIEM', escopos: ['ativos'] }), 'ok');
    assert.equal(erroDe({ descricao: 'SIEM', escopos: [...modelo.ESCOPOS_API], validadeDias: 365 }), 'ok');
    assert.equal(erroDe({}), 'DESCRICAO_INVALIDA');
    assert.equal(erroDe({ descricao: 123, escopos: ['ativos'] }), 'DESCRICAO_INVALIDA');
    assert.equal(erroDe({ descricao: 'SIEM', escopos: [{}] }), 'ESCOPOS_INVALIDOS');
    assert.equal(erroDe({ descricao: 'SIEM', escopos: ['ativos'], validadeDias: null }), 'VALIDADE_INVALIDA');
    assert.equal(erroDe({ descricao: 'SIEM', escopos: ['ativos'], validadeDias: -1 }), 'VALIDADE_INVALIDA');
  });

  it('os escopos do model são os da CHECK da migration', () => {
    const dir = raiz('backend/prisma/migrations');
    const pasta = readdirSync(dir).find((p) => p.endsWith('_token_api_externa'));
    assert.ok(pasta, 'migration do token da API externa');
    const sql = readFileSync(`${dir}/${pasta}/migration.sql`, 'utf8');
    const lista = /"escopos" <@ ARRAY\[([^\]]+)\]/.exec(sql)?.[1];
    assert.ok(lista);
    assert.deepEqual(lista.split(',').map((s) => s.trim().replace(/'/g, '')), [...modelo.ESCOPOS_API]);
    assert.ok(sql.includes(`BETWEEN 1 AND ${modelo.ESCOPOS_API.length}`));
    assert.ok(sql.includes(`BETWEEN 1 AND ${modelo.DESCRICAO_MAXIMA}`));
  });
});

describe('chave do token separada da sessão', () => {
  it('a chave derivada tem 256 bits, é estável e muda com o rótulo', () => {
    const k = chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API);
    assert.equal(k.length, 32);
    assert.deepEqual(k, chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API));
    assert.notDeepEqual(k, chaveDerivada('outro-rotulo'));
  });

  it('o token de sessão não tem o prefixo nem a audiência da API, e o de API não passa como sessão', () => {
    const sessao = gerarToken({ idUsuario: 'u', email: 'a@empresa.com', perfil: 'Administrador' });
    assert.ok(!sessao.startsWith(modelo.PREFIXO_TOKEN_API));
    assert.equal(JSON.parse(Buffer.from(sessao.split('.')[1], 'base64url').toString()).aud, undefined);
    assert.equal(verificarToken(modelo.PREFIXO_TOKEN_API + sessao), null);
    // O JWT do token de API (HS256, sem o prefixo) tambem nao passa como sessao: a sessao so aceita RS256.
    const jwtApi = jwt.sign({ idUsuario: 'u', perfil: 'Administrador' }, chaveDerivada(modelo.ROTULO_CHAVE_TOKEN_API), { algorithm: 'HS256', expiresIn: 60 });
    assert.equal(verificarToken(jwtApi), null);
  });
});

type Camada = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] } };
const rotas = (apiRouter.stack as Camada[])
  .filter((c) => c.route)
  .flatMap((c) => Object.keys(c.route!.methods).map((m) => ({ metodo: m, caminho: c.route!.path, handles: c.route!.stack.map((s) => s.handle) })));

describe('introspecção do router', () => {
  const v1 = rotas.filter((r) => r.caminho.startsWith('/v1/'));

  it('as rotas /v1 são só GET, com exigeTokenApi + escopo e sem a sessão', () => {
    assert.deepEqual(v1.map((r) => r.caminho).sort(), ['/v1/ativos', '/v1/campanhas', '/v1/dashboard', '/v1/vulnerabilidades']);
    for (const r of v1) {
      assert.equal(r.metodo, 'get', r.caminho);
      assert.equal(r.handles[0], exigeTokenApi, `${r.caminho}: exigeTokenApi primeiro`);
      assert.equal(r.handles.length, 3, `${r.caminho}: token, escopo e controller`);
      assert.ok(!r.handles.includes(exigeToken) && !r.handles.includes(exigeSessao), r.caminho);
    }
  });

  it('nenhuma rota fora de /v1 aceita o token de API', () => {
    for (const r of rotas.filter((x) => !x.caminho.startsWith('/v1/'))) assert.ok(!r.handles.includes(exigeTokenApi), r.caminho);
  });

  it('o OpenAPI documenta toda rota /v1 (e só elas), com 401 e 429', () => {
    const doc = JSON.parse(readFileSync(raiz('docs/api-externa.openapi.json'), 'utf8'));
    assert.equal(doc.openapi, '3.0.3');
    assert.deepEqual(Object.keys(doc.paths).sort(), v1.map((r) => r.caminho).sort());
    for (const [caminho, item] of Object.entries<any>(doc.paths)) {
      assert.deepEqual(Object.keys(item), ['get'], caminho);
      for (const status of ['200', '401', '403', '429']) assert.ok(item.get.responses[status], `${caminho} ${status}`);
    }
    assert.equal(doc.components.securitySchemes.tokenApi.scheme, 'bearer');
    // Toda referencia interna resolve.
    const texto = JSON.stringify(doc);
    for (const [, ref] of texto.matchAll(/"\$ref":"#\/([^"]+)"/g)) {
      const alvo = ref.split('/').reduce((o: any, k) => o?.[k], doc);
      assert.ok(alvo, `referência quebrada: ${ref}`);
    }
  });
});
