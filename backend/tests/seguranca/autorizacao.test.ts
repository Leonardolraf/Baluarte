// Pentest automatizado — AUTORIZAÇÃO E AUTENTICAÇÃO (OWASP A01/A07).
// Prova o RBAC do servidor contra a API REST real do Baluarte, num SQLite ISOLADO
// (ver helpers.ts). Cada it() é independente e determinístico.
//
// Vetores cobertos:
//  - Tokens forjados/adulterados: sem token, "Bearer " vazio, esquema não-Bearer,
//    assinatura de outro segredo, alg=none, payload editado, exp no passado,
//    idUsuario apontando para conta inexistente.
//  - RS256 (W07): HS256 assinado com a chave PÚBLICA como segredo (confusão de algoritmo),
//    alg=none com kid válido, kid desconhecido ou ausente, outro algoritmo assimétrico com a
//    chave certa, HS256 antigo fora da janela de transição; dentro dela, só o JWT_SECRET vale.
//  - Escalada vertical/horizontal: Colaborador nas rotas de operador/admin,
//    Analista nas rotas de admin, Colaborador forjando perfil "Administrador" no JWT
//    (o servidor relê o perfil do banco), criação de Administrador por não-admin.
//  - IDOR: Colaborador concluindo o treinamento de OUTRO destinatário.
//  - Perfil defasado no token após rebaixamento.
//  - Sessão: conta inativada/excluída perde acesso na hora; senha redefinida
//    encerra sessões antigas.
//  - Proteções: não inativar/excluir a própria conta; não rebaixar o último admin.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createPublicKey, generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  assinarComoServidor,
  chavePrivadaDeTeste,
  chavePublicaDeTestePem,
  prepararBanco,
  iniciarServidor,
  encerrarServidor,
  chamar,
  login,
  esperaErro,
  criarUsuario,
  criarUsuarioPendente,
  emailUnico,
  ADMIN,
  ANALISTA,
  SENHA_CONTA,
} from '../helpers.js';

prepararBanco(import.meta.url);
const { app } = await import('../../src/app.js');
const { prisma } = await import('../../src/config/db.js');

// prepararBanco já apontou JWT_PRIVATE_KEY para a chave de teste — é a mesma que o
// servidor usa, então conseguimos forjar tokens "bem assinados" e provar que a
// assinatura válida NÃO basta (o servidor ainda relê perfil/status do banco).
const forjar = assinarComoServidor;
const { kidDe } = await import('../../src/services/token.service.js');
const KID = kidDe(createPublicKey(chavePrivadaDeTeste()));
const SEGREDO_HS256_ANTIGO = process.env.JWT_SECRET as string;

/** Monta um JWT à mão (cabeçalho e assinatura livres), sem a validação da biblioteca. */
function montar(header: Record<string, unknown>, payload: Record<string, unknown>, assinar: (dados: string) => string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const dados = `${b64(header)}.${b64(payload)}`;
  return `${dados}.${assinar(dados)}`;
}
const hmac = (segredo: string) => (dados: string) => createHmac('sha256', segredo).update(dados).digest('base64url');
const agora = () => Math.floor(Date.now() / 1000);

let admin: string;
let analista: string;
let colaborador: string;
let contaColab: { id: string; email: string };

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  contaColab = await criarUsuario(admin, 'Colaborador', 'authz-colab');
  colaborador = await login(contaColab.email, SENHA_CONTA);
});

after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

// -----------------------------------------------------------------------------
describe('tokens forjados e adulterados → 401', () => {
  it('sem cabeçalho Authorization → TOKEN_AUSENTE', async () => {
    esperaErro(await chamar('GET', '/me'), 401, 'TOKEN_AUSENTE');
    esperaErro(await chamar('POST', '/assets', { body: { nome: 'X', tipo: 'Rede', host: '10.0.0.1' } }), 401, 'TOKEN_AUSENTE');
  });

  it('esquema Bearer sem credencial válida é rejeitado (401)', async () => {
    // O transporte HTTP remove o espaço em branco à direita do valor do cabeçalho,
    // então "Bearer " chega como "Bearer" (sem credencial): a app rejeita como
    // TOKEN_INVALIDO — ainda 401, uma negação segura. O caminho TOKEN_AUSENTE fica
    // provado pelo cabeçalho ausente (teste anterior).
    esperaErro(await chamar('GET', '/me', { headers: { Authorization: 'Bearer' } }), 401, 'TOKEN_INVALIDO');
    esperaErro(await chamar('GET', '/me', { headers: { Authorization: 'Bearer nao-e-um-jwt' } }), 401, 'TOKEN_INVALIDO');
  });

  it('esquema não-Bearer com credencial arbitrária → TOKEN_INVALIDO', async () => {
    esperaErro(await chamar('GET', '/me', { headers: { Authorization: 'Basic YWxhZGRpbjpvcGVuc2VzYW1l' } }), 401, 'TOKEN_INVALIDO');
    esperaErro(await chamar('GET', '/me', { headers: { Authorization: 'Token abc.def.ghi' } }), 401, 'TOKEN_INVALIDO');
  });

  it('token assinado com OUTRO segredo → TOKEN_INVALIDO', async () => {
    const forasteiro = jwt.sign({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' }, 'segredo-do-atacante', { expiresIn: '30m' });
    esperaErro(await chamar('GET', '/me', { token: forasteiro }), 401, 'TOKEN_INVALIDO');
    esperaErro(await chamar('GET', '/usuarios', { token: forasteiro }), 401, 'TOKEN_INVALIDO');
  });

  it('token com alg=none → TOKEN_INVALIDO (não aceita algoritmo sem assinatura)', async () => {
    const semAssinatura = jwt.sign(
      { idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' },
      null as unknown as string,
      { algorithm: 'none' },
    );
    esperaErro(await chamar('GET', '/me', { token: semAssinatura }), 401, 'TOKEN_INVALIDO');
    esperaErro(await chamar('GET', '/usuarios', { token: semAssinatura }), 401, 'TOKEN_INVALIDO');
  });

  it('payload editado sem re-assinar (perfil elevado) → TOKEN_INVALIDO', async () => {
    const valido = forjar({ idUsuario: contaColab.id, email: contaColab.email, perfil: 'Colaborador' });
    const [h, p, s] = valido.split('.');
    const corpo = JSON.parse(Buffer.from(p, 'base64url').toString());
    corpo.perfil = 'Administrador';
    corpo.idUsuario = 'u-000';
    const pAdulterado = Buffer.from(JSON.stringify(corpo)).toString('base64url');
    const adulterado = `${h}.${pAdulterado}.${s}`;
    esperaErro(await chamar('GET', '/me', { token: adulterado }), 401, 'TOKEN_INVALIDO');
    esperaErro(await chamar('GET', '/usuarios', { token: adulterado }), 401, 'TOKEN_INVALIDO');
  });

  it('token expirado (exp no passado) → TOKEN_INVALIDO', async () => {
    const expirado = forjar({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' }, { expiresIn: '-10s' });
    esperaErro(await chamar('GET', '/me', { token: expirado }), 401, 'TOKEN_INVALIDO');
  });

  it('token bem assinado para idUsuario inexistente → USUARIO_REMOVIDO', async () => {
    const fantasma = forjar({ idUsuario: 'usuario-que-nao-existe', email: 'fantasma@empresa.com', perfil: 'Administrador' });
    esperaErro(await chamar('GET', '/me', { token: fantasma }), 401, 'USUARIO_REMOVIDO');
    // Nem mesmo com perfil "Administrador" no token o fantasma alcança rota de admin.
    esperaErro(await chamar('GET', '/usuarios', { token: fantasma }), 401, 'USUARIO_REMOVIDO');
  });
});

// -----------------------------------------------------------------------------
describe('RS256 com algoritmo e kid fixados (W07) → 401', () => {
  const adminPayload = () => ({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador', iat: agora(), exp: agora() + 600 });

  it('o login emite RS256 com o kid da chave do servidor', async () => {
    const token = await login(ADMIN.email, ADMIN.senha);
    const { header } = jwt.decode(token, { complete: true })!;
    assert.equal(header.alg, 'RS256');
    assert.equal(header.kid, KID);
    assert.equal((await chamar('GET', '/me', { token })).status, 200);
  });

  it('HS256 assinado com a chave PÚBLICA como segredo (confusão de algoritmo) → TOKEN_INVALIDO', async () => {
    const publica = chavePublicaDeTestePem();
    for (const segredo of [publica, publica.trim()]) {
      for (const header of [{ alg: 'HS256', typ: 'JWT', kid: KID }, { alg: 'HS256', typ: 'JWT' }]) {
        const confuso = montar(header, adminPayload(), hmac(segredo));
        esperaErro(await chamar('GET', '/me', { token: confuso }), 401, 'TOKEN_INVALIDO');
        esperaErro(await chamar('GET', '/usuarios', { token: confuso }), 401, 'TOKEN_INVALIDO');
      }
    }
  });

  it('alg=none com o kid verdadeiro, com e sem assinatura → TOKEN_INVALIDO', async () => {
    for (const alg of ['none', 'None', 'NONE']) {
      const semAssinatura = montar({ alg, typ: 'JWT', kid: KID }, adminPayload(), () => '');
      esperaErro(await chamar('GET', '/me', { token: semAssinatura }), 401, 'TOKEN_INVALIDO');
    }
    const valido = forjar({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' });
    const [, p, s] = valido.split('.');
    const trocado = `${Buffer.from(JSON.stringify({ alg: 'none', kid: KID })).toString('base64url')}.${p}.${s}`;
    esperaErro(await chamar('GET', '/me', { token: trocado }), 401, 'TOKEN_INVALIDO');
  });

  it('kid desconhecido ou ausente → TOKEN_INVALIDO, mesmo com a assinatura da chave certa', async () => {
    const payload = { idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' };
    const kidErrado = jwt.sign(payload, chavePrivadaDeTeste(), { algorithm: 'RS256', keyid: 'chave-que-nao-existe', expiresIn: '30m' });
    const semKid = jwt.sign(payload, chavePrivadaDeTeste(), { algorithm: 'RS256', expiresIn: '30m' });
    const { privateKey: doAtacante, publicKey: publicaDoAtacante } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const outraChave = jwt.sign(payload, doAtacante, { algorithm: 'RS256', keyid: kidDe(publicaDoAtacante), expiresIn: '30m' });
    const outraChaveKidCerto = jwt.sign(payload, doAtacante, { algorithm: 'RS256', keyid: KID, expiresIn: '30m' });
    for (const token of [kidErrado, semKid, outraChave, outraChaveKidCerto]) {
      esperaErro(await chamar('GET', '/me', { token }), 401, 'TOKEN_INVALIDO');
    }
  });

  it('outro algoritmo assimétrico com a chave e o kid certos (RS512, PS256) → TOKEN_INVALIDO', async () => {
    const payload = { idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' };
    for (const algorithm of ['RS512', 'PS256'] as const) {
      const token = jwt.sign(payload, chavePrivadaDeTeste(), { algorithm, keyid: KID, expiresIn: '30m' });
      esperaErro(await chamar('GET', '/me', { token }), 401, 'TOKEN_INVALIDO');
    }
  });

  it('HS256 com o JWT_SECRET antigo e a transição desligada (padrão) → TOKEN_INVALIDO', async () => {
    const antigo = jwt.sign({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' }, SEGREDO_HS256_ANTIGO, { expiresIn: '30m' });
    esperaErro(await chamar('GET', '/me', { token: antigo }), 401, 'TOKEN_INVALIDO');
  });
});

describe('transição do HS256 (JWT_HS256_ACEITAR_ATE)', () => {
  const comPrazo = async (prazo: string, corpo: () => Promise<void>) => {
    process.env.JWT_HS256_ACEITAR_ATE = prazo;
    try { await corpo(); } finally { delete process.env.JWT_HS256_ACEITAR_ATE; }
  };
  const futuro = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  it('dentro do prazo, o token HS256 antigo (assinado com o JWT_SECRET) ainda vale', async () => {
    const antigo = jwt.sign({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' }, SEGREDO_HS256_ANTIGO, { expiresIn: '30m' });
    await comPrazo(futuro(), async () => {
      assert.equal((await chamar('GET', '/me', { token: antigo })).status, 200);
      // Renovar troca o token antigo por um RS256: a sessão migra sem novo login.
      const r = await chamar('POST', '/auth/renovar', { token: antigo });
      assert.equal(r.status, 200);
      assert.equal(jwt.decode(r.body.dados.token, { complete: true })!.header.alg, 'RS256');
    });
  });

  it('dentro do prazo, HS256 com a chave pública ou outro segredo continua recusado', async () => {
    const payload = { idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador', iat: agora(), exp: agora() + 600 };
    await comPrazo(futuro(), async () => {
      for (const segredo of [chavePublicaDeTestePem(), 'segredo-do-atacante']) {
        const token = montar({ alg: 'HS256', typ: 'JWT' }, payload, hmac(segredo));
        esperaErro(await chamar('GET', '/me', { token }), 401, 'TOKEN_INVALIDO');
      }
    });
  });

  it('prazo vencido ou data inválida → o HS256 antigo é recusado', async () => {
    const antigo = jwt.sign({ idUsuario: 'u-000', email: ADMIN.email, perfil: 'Administrador' }, SEGREDO_HS256_ANTIGO, { expiresIn: '30m' });
    for (const prazo of [new Date(Date.now() - 1000).toISOString(), 'amanhã']) {
      await comPrazo(prazo, async () => {
        esperaErro(await chamar('GET', '/me', { token: antigo }), 401, 'TOKEN_INVALIDO');
      });
    }
  });
});

// -----------------------------------------------------------------------------
describe('escalada vertical e horizontal → 403', () => {
  it('Colaborador não opera a plataforma (scans, assets, campaigns, listas técnicas)', async () => {
    esperaErro(await chamar('POST', '/scans', { token: colaborador, body: { ativoId: 'ativo-001' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/assets', { token: colaborador, body: { nome: 'X', tipo: 'Rede', host: '10.9.9.9' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/campaigns', { token: colaborador, body: { nome: 'X', destinatario: 'a@empresa.com', template: 'urgencia' } }), 403, 'PERFIL_SEM_PERMISSAO');
    for (const rota of ['/vulnerabilidades', '/campanhas', '/assets']) {
      esperaErro(await chamar('GET', rota, { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
    }
    esperaErro(await chamar('PATCH', '/vulnerabilidades/qualquer', { token: colaborador, body: { status: 'Risco aceito' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('DELETE', '/campanhas/qualquer', { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
  });

  it('Colaborador não acessa a gestão de usuários (GET/POST/PATCH/DELETE)', async () => {
    esperaErro(await chamar('GET', '/usuarios', { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/users', { token: colaborador, body: { nome: 'X', email: emailUnico('nope'), perfil: 'Colaborador' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/users', { token: colaborador, body: { nome: 'X', email: emailUnico('nope'), perfil: 'Administrador' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('PATCH', `/users/${contaColab.id}`, { token: colaborador, body: { nome: 'Z' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('DELETE', `/users/${contaColab.id}`, { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
  });

  it('Analista lê listas técnicas mas não gerencia usuários (GET/PATCH/DELETE /users)', async () => {
    assert.equal((await chamar('GET', '/vulnerabilidades', { token: analista })).status, 200);
    esperaErro(await chamar('GET', '/usuarios', { token: analista }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('PATCH', `/users/${contaColab.id}`, { token: analista, body: { nome: 'X' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('DELETE', `/users/${contaColab.id}`, { token: analista }), 403, 'PERFIL_SEM_PERMISSAO');
  });

  it('Analista não cria Administrador (escalada vertical), mas cria Analista/Colaborador', async () => {
    esperaErro(
      await chamar('POST', '/users', { token: analista, body: { nome: 'Escalada', email: emailUnico('escalada'), perfil: 'Administrador' } }),
      403,
      'PERFIL_SEM_PERMISSAO',
    );
    assert.equal((await chamar('POST', '/users', { token: analista, body: { nome: 'Ok', email: emailUnico('analista.novo'), perfil: 'Analista' } })).status, 201);
    assert.equal((await chamar('POST', '/users', { token: analista, body: { nome: 'Ok', email: emailUnico('colab.novo'), perfil: 'Colaborador' } })).status, 201);
  });

  it('JWT com perfil "Administrador" NÃO vence: o servidor decide pelo perfil do banco → 403', async () => {
    // Token bem assinado, mas o idUsuario é de um Colaborador real. exigePerfil usa o
    // perfil ATUAL do banco (Colaborador), não o que está no JWT.
    const forjado = forjar({ idUsuario: contaColab.id, email: contaColab.email, perfil: 'Administrador' });
    // Sanidade: o token é aceito para uma rota que só exige autenticação.
    const me = await chamar('GET', '/me', { token: forjado });
    assert.equal(me.status, 200);
    assert.equal(me.body.dados.perfil, 'Colaborador', 'o /me reflete o perfil do banco, não o do token');
    // Mas é barrado em toda rota privilegiada.
    esperaErro(await chamar('GET', '/usuarios', { token: forjado }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/users', { token: forjado, body: { nome: 'X', email: emailUnico('forjado'), perfil: 'Administrador' } }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('POST', '/scans', { token: forjado, body: { ativoId: 'ativo-001' } }), 403, 'PERFIL_SEM_PERMISSAO');
  });
});

// -----------------------------------------------------------------------------
// Cartão #23 da lista "Melhorias": a matriz inteira do cadastro de ativo num lugar só, com a
// prova de que a recusa não deixa rastro (nem ativo, nem registro de auditoria).
describe('POST /assets — matriz de perfis (cartão #23)', () => {
  const corpo = (host: string) => ({ nome: 'Ativo da matriz', tipo: 'Servidor', host });
  const rastro = async (host: string) => ({
    ativos: await prisma.asset.count({ where: { host } }),
    auditoria: await prisma.auditLog.count({ where: { acao: 'CRIAR_ATIVO', detalhe: { contains: host } } }),
  });

  it('sem token → 401 TOKEN_AUSENTE, sem ativo nem auditoria', async () => {
    const host = `matriz-sem-token-${Date.now()}.empresa.com`;
    esperaErro(await chamar('POST', '/assets', { body: corpo(host) }), 401, 'TOKEN_AUSENTE');
    assert.deepEqual(await rastro(host), { ativos: 0, auditoria: 0 });
  });

  it('Colaborador → 403 PERFIL_SEM_PERMISSAO, sem ativo nem auditoria (inclusive com corpo inválido)', async () => {
    const host = `matriz-colab-${Date.now()}.empresa.com`;
    esperaErro(await chamar('POST', '/assets', { token: colaborador, body: corpo(host) }), 403, 'PERFIL_SEM_PERMISSAO');
    // A autorização vem antes da validação: corpo vazio não vira 400 e não revela as regras.
    esperaErro(await chamar('POST', '/assets', { token: colaborador, body: {} }), 403, 'PERFIL_SEM_PERMISSAO');
    assert.deepEqual(await rastro(host), { ativos: 0, auditoria: 0 });
  });

  it('Analista → 201, com o ativo gravado e a auditoria CRIAR_ATIVO', async () => {
    const host = `matriz-analista-${Date.now()}.empresa.com`;
    const r = await chamar('POST', '/assets', { token: analista, body: corpo(host) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.dados.host, host);
    assert.deepEqual(await rastro(host), { ativos: 1, auditoria: 1 });
  });

  it('Administrador → 201', async () => {
    const host = `matriz-admin-${Date.now()}.empresa.com`;
    assert.equal((await chamar('POST', '/assets', { token: admin, body: corpo(host) })).status, 201);
    assert.deepEqual(await rastro(host), { ativos: 1, auditoria: 1 });
  });
});

// -----------------------------------------------------------------------------
describe('IDOR — treinamento pós-clique pertence ao destinatário', () => {
  it('Colaborador não conclui o treinamento de OUTRO destinatário (403), mas o dono conclui (200)', async () => {
    const dono = await criarUsuario(admin, 'Colaborador', 'idor-dono');
    const tokenDono = await login(dono.email, SENHA_CONTA);
    const contaIntruso = await criarUsuario(admin, 'Colaborador', 'idor-intruso');
    const tokenIntruso = await login(contaIntruso.email, SENHA_CONTA);

    const campanha = await prisma.campaign.create({
      data: {
        nome: 'IDOR treino',
        template: 'autoridade',
        status: 'ATIVA',
        eventos: { create: [{ userId: dono.id, destinatario: dono.email, enviadoEm: new Date(), clicadoEm: new Date() }] },
      },
      include: { eventos: true },
    });
    const tokenTreino = campanha.eventos[0].id;

    // Leitura: sem token → 401; intruso → 403; o dono lê.
    esperaErro(await chamar('GET', `/treinamentos/${tokenTreino}`), 401, 'TOKEN_AUSENTE');
    esperaErro(await chamar('GET', `/treinamentos/${tokenTreino}`, { token: tokenIntruso }), 403, 'TREINAMENTO_DE_OUTRO_USUARIO');
    assert.equal((await chamar('GET', `/treinamentos/${tokenTreino}`, { token: tokenDono })).status, 200);
    // O id do evento não abre o link público do e-mail.
    esperaErro(await chamar('GET', `/treinamentos/link/${tokenTreino}`), 404, 'TREINAMENTO_NAO_ENCONTRADO');

    // Sem token → 401; intruso (outro colaborador) → 403; token desconhecido → 404.
    esperaErro(await chamar('POST', `/treinamentos/${tokenTreino}/concluir`), 401, 'TOKEN_AUSENTE');
    esperaErro(await chamar('POST', `/treinamentos/${tokenTreino}/concluir`, { token: tokenIntruso }), 403, 'TREINAMENTO_DE_OUTRO_USUARIO');
    esperaErro(await chamar('POST', '/treinamentos/inexistente/concluir', { token: tokenDono }), 404, 'TREINAMENTO_NAO_ENCONTRADO');

    // O treinamento continua não concluído (a tentativa do intruso não teve efeito).
    const antes = await prisma.campaignEvent.findUnique({ where: { id: tokenTreino } });
    assert.equal(antes!.treinou, false, 'a tentativa do intruso não pode ter marcado o treinamento');

    // O dono conclui o próprio.
    const ok = await chamar('POST', `/treinamentos/${tokenTreino}/concluir`, { token: tokenDono });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.dados.concluido, true);
  });
});

// -----------------------------------------------------------------------------
describe('perfil defasado no token e ciclo de sessão', () => {
  it('rebaixar um admin invalida o poder do token antigo (ainda "Administrador") → 403', async () => {
    const conta2 = await criarUsuario(admin, 'Administrador', 'authz-admin2');
    const token2 = await login(conta2.email, SENHA_CONTA);
    // Com dois admins ativos, o token2 opera a gestão de usuários.
    assert.equal((await chamar('GET', '/usuarios', { token: token2 })).status, 200);

    // u-000 rebaixa o segundo admin para Analista (há 2 admins → permitido).
    const rebaixa = await chamar('PATCH', `/users/${conta2.id}`, { token: admin, body: { perfil: 'Analista' } });
    assert.equal(rebaixa.status, 200);

    // O token2 ainda carrega "Administrador", mas o banco manda: 403.
    esperaErro(await chamar('GET', '/usuarios', { token: token2 }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('DELETE', `/users/${contaColab.id}`, { token: token2 }), 403, 'PERFIL_SEM_PERMISSAO');

    // Limpa: o segundo usou o Baluarte (deu ciência do aviso), então não é excluível
    // (USUARIO_COM_CIENCIA); inativá-lo mantém u-000 como único admin ativo.
    esperaErro(await chamar('DELETE', `/users/${conta2.id}`, { token: admin }), 409, 'USUARIO_COM_CIENCIA');
    assert.equal((await chamar('PATCH', `/users/${conta2.id}`, { token: admin, body: { status: 'Inativo' } })).status, 200);
  });

  it('conta inativada perde acesso na hora (401 USUARIO_INATIVO) e o login é recusado (403)', async () => {
    const conta = await criarUsuario(admin, 'Analista', 'authz-inativo');
    const token = await login(conta.email, SENHA_CONTA);
    assert.equal((await chamar('GET', '/me', { token })).status, 200);

    assert.equal((await chamar('PATCH', `/users/${conta.id}`, { token: admin, body: { status: 'Inativo' } })).status, 200);

    esperaErro(await chamar('GET', '/me', { token }), 401, 'USUARIO_INATIVO');
    esperaErro(await chamar('GET', '/vulnerabilidades', { token }), 401, 'USUARIO_INATIVO');
    esperaErro(await chamar('POST', '/login', { body: { email: conta.email, senha: SENHA_CONTA } }), 403, 'USUARIO_INATIVO');
  });

  it('conta excluída invalida o token na hora → 401 USUARIO_REMOVIDO', async () => {
    // Sem ciência do aviso (só assim a conta é excluível): o token vale nas exceções do gate.
    const conta = await criarUsuario(admin, 'Colaborador', 'authz-removido', { cienciaAviso: false });
    const token = await login(conta.email, SENHA_CONTA);
    assert.equal((await chamar('GET', '/monitoramento/aviso', { token })).status, 200);

    assert.equal((await chamar('DELETE', `/users/${conta.id}`, { token: admin })).status, 200);

    esperaErro(await chamar('GET', '/me', { token }), 401, 'USUARIO_REMOVIDO');
    esperaErro(await chamar('GET', '/monitoramento/aviso', { token }), 401, 'USUARIO_REMOVIDO');
  });

  it('redefinição de senha encerra as sessões abertas antes → 401 SENHA_REDEFINIDA', async () => {
    const conta = await criarUsuario(admin, 'Analista', 'authz-senha');
    const token = await login(conta.email, SENHA_CONTA);
    assert.equal((await chamar('GET', '/me', { token })).status, 200);

    // Marca a senha como redefinida DEPOIS da emissão do token (o servidor compara iat).
    await prisma.user.update({ where: { id: conta.id }, data: { senhaAlteradaEm: new Date(Date.now() + 60_000) } });

    esperaErro(await chamar('GET', '/me', { token }), 401, 'SENHA_REDEFINIDA');
    esperaErro(await chamar('GET', '/vulnerabilidades', { token }), 401, 'SENHA_REDEFINIDA');
  });
});

// -----------------------------------------------------------------------------
describe('proteções da gestão de administradores', () => {
  it('o admin não inativa nem exclui a própria conta (422)', async () => {
    esperaErro(await chamar('PATCH', '/users/u-000', { token: admin, body: { status: 'Inativo' } }), 422, 'AUTO_INATIVACAO');
    esperaErro(await chamar('DELETE', '/users/u-000', { token: admin }), 422, 'AUTO_EXCLUSAO');
  });

  it('não é possível rebaixar nem excluir o último administrador ativo (409 ULTIMO_ADMIN)', async () => {
    // Neste ponto u-000 é o único Administrador do banco.
    const outrosAdmins = await prisma.user.count({ where: { perfil: 'Administrador', status: { not: 'Inativo' }, id: { not: 'u-000' } } });
    assert.equal(outrosAdmins, 0, 'pré-condição: u-000 deve ser o único admin ativo');

    esperaErro(await chamar('PATCH', '/users/u-000', { token: admin, body: { perfil: 'Analista' } }), 409, 'ULTIMO_ADMIN');
    // u-000 continua Administrador e operando normalmente.
    assert.equal((await chamar('GET', '/usuarios', { token: admin })).status, 200);
  });

  it('administrador Pendente não conta como outro admin: rebaixar ou excluir o único Ativo dá 409 ULTIMO_ADMIN (B10)', async () => {
    // Convite não aceito: a conta existe como Administrador, mas não entra por login.
    const pendente = await criarUsuarioPendente(admin, 'Administrador', 'authz-admin-pendente');
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: pendente.id } })).status, 'Pendente');

    esperaErro(await chamar('PATCH', '/users/u-000', { token: admin, body: { perfil: 'Analista' } }), 409, 'ULTIMO_ADMIN');

    // DELETE: pela API, quem exclui é outro admin Ativo (que já garantiria o acesso). A regra
    // é exercida no service com o banco real, como faria um segundo admin.
    const usuarioService = await import('../../src/services/usuario.service.js');
    await assert.rejects(
      usuarioService.excluir({ id: 'ator-externo', perfil: 'Administrador' }, 'u-000'),
      (e: { status?: number; codigo?: string }) => e.status === 409 && e.codigo === 'ULTIMO_ADMIN',
    );
    const u000 = await prisma.user.findUniqueOrThrow({ where: { id: 'u-000' } });
    assert.equal(u000.perfil, 'Administrador');

    // O admin Pendente, por sua vez, não é protegido pela regra: pode ser excluído.
    assert.equal((await chamar('DELETE', `/users/${pendente.id}`, { token: admin })).status, 200);
  });
});

// -----------------------------------------------------------------------------
// Métrica S1 do Plano de Qualidade v2: toda rota protegida precisa ter teste de 401 sem token.
// A lista sai do próprio roteador (apiRouter.stack), então uma rota nova com exigeToken ou
// exigeSessao entra aqui sozinha; uma rota que perder a proteção sai da conta e o teste do
// mínimo abaixo avisa. Parâmetros de caminho (":id", ":token") viram um valor qualquer: a
// autenticação roda antes de qualquer validação de id ou de corpo.
describe('fechado por padrão: toda rota protegida responde 401 sem token (S1)', () => {
  it('cada rota com exigeToken/exigeSessao do roteador devolve 401 TOKEN_AUSENTE sem cabeçalho', async () => {
    const { apiRouter } = await import('../../src/routes/index.js');
    const rotas: { metodo: string; caminho: string }[] = [];
    for (const camada of apiRouter.stack as any[]) {
      if (!camada.route) continue;
      const nomes = camada.route.stack.map((l: any) => l.name);
      if (!nomes.includes('exigeToken') && !nomes.includes('exigeSessao')) continue;
      for (const metodo of Object.keys(camada.route.methods)) {
        rotas.push({ metodo: metodo.toUpperCase(), caminho: String(camada.route.path).replace(/:[A-Za-z]+/g, 'id-qualquer') });
      }
    }
    // 47 rotas protegidas em 24/11/2026; menos que isso quer dizer que alguma perdeu a proteção.
    assert.ok(rotas.length >= 47, `esperava ao menos 47 rotas protegidas, achei ${rotas.length}`);
    const falhas: string[] = [];
    for (const { metodo, caminho } of rotas) {
      const r = await chamar(metodo, caminho, metodo === 'GET' || metodo === 'DELETE' ? {} : { body: {} });
      if (r.status !== 401 || r.body?.codigoErro !== 'TOKEN_AUSENTE') falhas.push(`${metodo} ${caminho} -> ${r.status} ${r.body?.codigoErro ?? ''}`);
    }
    assert.deepEqual(falhas, [], 'rotas protegidas que não responderam 401 TOKEN_AUSENTE sem token');
  });

  it('Colaborador não lê o detalhe de um achado: GET /vulnerabilidades/:id → 403', async () => {
    esperaErro(await chamar('GET', '/vulnerabilidades/qualquer', { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
    // O mesmo pedido de quem opera a plataforma passa da autorização (o id não existe → 404).
    assert.notEqual((await chamar('GET', '/vulnerabilidades/qualquer', { token: analista })).status, 403);
  });
});
