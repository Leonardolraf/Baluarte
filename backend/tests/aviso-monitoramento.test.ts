// B18 — aviso ao colaborador sobre o monitoramento da estação (RNF-006, LGPD): o texto servido
// pela API, o registro de ciência por versão (idempotente, auditado), a lista do Administrador
// e a garantia de que o agente osquery só recebe consultas de programas, sistema e portas
// (o que o aviso promete). Banco Postgres isolado (baluarte_test_aviso_monitoramento).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  ADMIN,
  ANALISTA,
  chamar,
  criarUsuario,
  criarUsuarioPendente,
  encerrarServidor,
  esperaErro,
  iniciarServidor,
  login,
  prepararBanco,
  SENHA_CONTA,
} from './helpers.js';

prepararBanco(import.meta.url);

const SEGREDO = randomBytes(24).toString('hex');
process.env.OSQUERY_ENROLL_SECRET = SEGREDO;
// W02: um SHA-256 conhecido para a consulta por hash ser agendada (o banco do teste não tem ameaça).
const HASH_CONHECIDO = 'a'.repeat(64);
process.env.AGENTE_MALWARE_HASHES = HASH_CONHECIDO;
delete process.env.AGENTE_MALWARE_PASTAS;

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { VERSAO_AVISO, AVISO_RASCUNHO, TEXTO_AVISO, duracaoPorExtenso } = await import('../src/models/avisoMonitoramento.model.js');
const { QUERIES } = await import('../src/models/agente.model.js');

const AVISO = '/monitoramento/aviso';
const CIENCIA = '/monitoramento/ciencia';
const CIENCIAS = '/monitoramento/ciencias';

let admin: string;
let analista: string;
/** Colaborador SEM ciência (as contas do seed já nascem com ela): os testes de registro em sequência. */
let colaborador: string;
let colabId: string;

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  const c = await novoUsuario('Colaborador');
  colaborador = c.token;
  colabId = c.id;
});
after(async () => {
  await encerrarServidor();
  await prisma.$disconnect();
});

type Ciencia = {
  id: string;
  versao: string;
  registradaEm: string;
  usuario: { id: string; nome: string; email: string; perfil: string; status: string };
};
type Resumo = { total: number; pagina: number; tamanho: number; versaoAtual: string; pendentesVersaoAtual: number };

async function listar(query = '', token = admin) {
  const r = await chamar('GET', `${CIENCIAS}${query}`, { token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { status: string; dados: Ciencia[]; resumo: Resumo };
}

/**
 * Um usuário novo, ativo, logado e SEM ciência ({ cienciaAviso: false }), para testes que não
 * podem herdar ciência de outro. Sem ciência ele só passa pelas 4 exceções do gate.
 */
async function novoUsuario(perfil: 'Administrador' | 'Analista' | 'Colaborador' = 'Colaborador') {
  const u = await criarUsuario(admin, perfil, 'b18', { cienciaAviso: false });
  return { ...u, token: await login(u.email, SENHA_CONTA) };
}

describe('GET /monitoramento/aviso', () => {
  it('sem token: 401', async () => {
    const r = await chamar('GET', AVISO);
    assert.equal(r.status, 401);
  });

  for (const perfil of ['Administrador', 'Analista', 'Colaborador'] as const) {
    it(`${perfil} sem ciência: texto aprovado, versão e ciência ainda não registrada`, async () => {
      const { token } = await novoUsuario(perfil);
      const r = await chamar('GET', AVISO, { token });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = r.body.dados;
      assert.equal(d.versao, VERSAO_AVISO);
      // W02 (2026-12-05): texto publicado com a autorização do Leo em 05/12/2026.
      assert.equal(d.rascunho, AVISO_RASCUNHO);
      assert.equal(d.rascunho, false);
      assert.equal(d.titulo, TEXTO_AVISO.titulo);
      assert.equal(d.introducao, TEXTO_AVISO.introducao);
      assert.deepEqual(d.secoes, TEXTO_AVISO.secoes);
      assert.deepEqual(d.ciencia, { registrada: false, registradaEm: null });
    });
  }

  it('o texto cobre o que o cartão pede: coletado, não coletado, finalidade, acesso, retenção, base legal, direitos e dúvidas, ciência', async () => {
    const r = await chamar('GET', AVISO, { token: colaborador });
    const ids = (r.body.dados.secoes as { id: string }[]).map((s) => s.id);
    assert.deepEqual(ids, ['sobre', 'coletado', 'nao-coletado', 'finalidade', 'acesso', 'retencao', 'base-legal', 'direitos', 'ciencia']);
    const texto = JSON.stringify(r.body.dados);
    assert.match(texto, /artigo 7º, inciso IX/);
    assert.match(texto, /artigo 46/);
    for (const termo of ['Programas instalados', 'Sistema operacional', 'Portas de rede', 'Arquivos maliciosos em pastas de risco', 'incluindo as subpastas', 'nunca o disco inteiro', 'que pode conter o nome da pasta do usuário', 'sem o caminho do arquivo', 'trilha de auditoria da plataforma', 'O conteúdo dos arquivos não é enviado ao Baluarte', 'O Colaborador não possui permissão', 'inventário técnico mais recente', 'encarregado pelo tratamento de dados pessoais'])
      assert.ok(texto.includes(termo), `o texto não fala de "${termo}"`);
    for (const naoColetado of ['Arquivos pessoais ou documentos', 'e-mails', 'Histórico de navegação', 'teclado', 'Capturas de tela', 'localização'])
      assert.ok(texto.includes(naoColetado), `o texto não diz que não coleta "${naoColetado}"`);
    // Produtividade só aparece negada (o monitoramento NÃO serve para isso).
    const comProdutividade = [...texto.matchAll(/[^."]*produtividade[^."]*/g)].map((m) => m[0]);
    assert.equal(comProdutividade.length, 2, comProdutividade.join(' | '));
    for (const frase of comProdutividade) assert.match(frase, /não (tem como objetivo|se destinam)/, frase);
    // Ciência, não consentimento, com o rótulo do botão que a tela tem de usar.
    assert.ok(texto.includes('Li e estou ciente'));
    assert.ok(texto.includes('não constitui solicitação de consentimento'));
    // O texto diz o que o gate faz: sem ciência, o acesso fica bloqueado; texto novo pede ciência nova.
    assert.ok(texto.includes('O reconhecimento deste aviso é condição para a utilização da plataforma Baluarte'));
    // A introdução (aprovada em 19/10) já diz que, sem ciência, o acesso fica bloqueado (o gate).
    assert.ok(r.body.dados.introducao.includes('O reconhecimento deste aviso é condição para a utilização da plataforma: enquanto a ciência não for registrada, o acesso aos recursos do sistema permanece bloqueado.'));
    assert.ok(texto.includes('uma nova confirmação de ciência será solicitada'));
  });

  it('a versão em vigor é o texto do W02 (2026-12-05), autorizado pelo Leo em 05/12/2026; a de 19/10 e o rascunho de 04/12 deixaram de valer', () => {
    assert.equal(VERSAO_AVISO, '2026-12-05');
    assert.equal(AVISO_RASCUNHO, false);
  });
});

describe('POST /monitoramento/ciencia', () => {
  it('sem token: 401', async () => {
    const r = await chamar('POST', CIENCIA, { body: { versao: VERSAO_AVISO } });
    assert.equal(r.status, 401);
  });

  it('versão ausente, em outro tipo, objeto ou fora do formato: 400 VERSAO_INVALIDA', async () => {
    for (const body of [{}, { versao: '' }, { versao: 20261008 }, { versao: { $ne: 'x' } }, { versao: ['2026-10-08'] }, { versao: 'a b' }, { versao: 'x'.repeat(33) }])
      esperaErro(await chamar('POST', CIENCIA, { token: colaborador, body }), 400, 'VERSAO_INVALIDA');
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: colabId } }), 0);
  });

  it('versão diferente da atual (texto mudou depois da leitura): 409 VERSAO_DESATUALIZADA, nada gravado', async () => {
    esperaErro(await chamar('POST', CIENCIA, { token: colaborador, body: { versao: '2026-01-01' } }), 409, 'VERSAO_DESATUALIZADA');
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: colabId } }), 0);
  });

  it('Colaborador registra: 201 com quando e qual versão; grava quem, quando e a versão; audita uma vez', async () => {
    const antes = Date.now();
    const r = await chamar('POST', CIENCIA, { token: colaborador, body: { versao: VERSAO_AVISO } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.dados.versao, VERSAO_AVISO);
    assert.equal(r.body.dados.nova, true);
    const quando = Date.parse(r.body.dados.registradaEm);
    assert.ok(quando >= antes - 1000 && quando <= Date.now() + 1000);

    const linhas = await prisma.monitoringAcknowledgement.findMany({ where: { userId: colabId } });
    assert.equal(linhas.length, 1);
    assert.equal(linhas[0].versao, VERSAO_AVISO);
    assert.equal(linhas[0].registradaEm.toISOString(), r.body.dados.registradaEm);

    const auditoria = await prisma.auditLog.findMany({ where: { acao: 'REGISTRAR_CIENCIA_MONITORAMENTO', usuarioId: colabId } });
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0].detalhe, `versao=${VERSAO_AVISO}`);
  });

  it('idempotente: a mesma versão de novo devolve 200 com a ciência original, sem linha nem auditoria nova', async () => {
    const original = await prisma.monitoringAcknowledgement.findUniqueOrThrow({
      where: { userId_versao: { userId: colabId, versao: VERSAO_AVISO } },
    });
    const r = await chamar('POST', CIENCIA, { token: colaborador, body: { versao: VERSAO_AVISO } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.nova, false);
    assert.equal(r.body.dados.registradaEm, original.registradaEm.toISOString());
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: colabId } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { acao: 'REGISTRAR_CIENCIA_MONITORAMENTO', usuarioId: colabId } }), 1);
  });

  it('depois da ciência, o aviso diz que ela está registrada e quando', async () => {
    const r = await chamar('GET', AVISO, { token: colaborador });
    assert.equal(r.body.dados.ciencia.registrada, true);
    const linha = await prisma.monitoringAcknowledgement.findFirstOrThrow({ where: { userId: colabId } });
    assert.equal(r.body.dados.ciencia.registradaEm, linha.registradaEm.toISOString());
  });

  it('cliques simultâneos: uma ciência só, um 201, uma auditoria e nenhum 500', async () => {
    const u = await novoUsuario();
    const rs = await Promise.all(Array.from({ length: 6 }, () => chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 201]);
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: u.id } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { acao: 'REGISTRAR_CIENCIA_MONITORAMENTO', usuarioId: u.id } }), 1);
  });

  it('ciência de uma versão antiga não vale para a atual', async () => {
    const u = await novoUsuario('Analista');
    // 2026-10-08: o rascunho publicado na demonstração antes da aprovação. Quem deu ciência dele
    // precisa ler o texto aprovado e registrar de novo.
    await prisma.monitoringAcknowledgement.create({ data: { userId: u.id, versao: '2026-10-08' } });
    const r = await chamar('GET', AVISO, { token: u.token });
    assert.deepEqual(r.body.dados.ciencia, { registrada: false, registradaEm: null });
    esperaErro(await chamar('POST', CIENCIA, { token: u.token, body: { versao: '2026-10-08' } }), 409, 'VERSAO_DESATUALIZADA');
    // A nova ciência convive com a antiga (histórico por versão).
    assert.equal((await chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } })).status, 201);
    const versoes = (await prisma.monitoringAcknowledgement.findMany({ where: { userId: u.id } })).map((c) => c.versao).sort();
    assert.deepEqual(versoes, ['2026-10-08', VERSAO_AVISO].sort());
  });

  it('o banco recusa versão fora do formato (CHECK) e a mesma versão duas vezes (único)', async () => {
    await assert.rejects(prisma.monitoringAcknowledgement.create({ data: { userId: 'u-001', versao: 'versão com espaço' } }));
    await prisma.monitoringAcknowledgement.create({ data: { userId: 'u-001', versao: 'teste-unico' } });
    await assert.rejects(prisma.monitoringAcknowledgement.create({ data: { userId: 'u-001', versao: 'teste-unico' } }));
    await prisma.monitoringAcknowledgement.deleteMany({ where: { userId: 'u-001', versao: 'teste-unico' } });
  });
});

describe('GET /monitoramento/ciencias (só Administrador)', () => {
  it('sem token 401; Analista e Colaborador 403 PERFIL_SEM_PERMISSAO', async () => {
    assert.equal((await chamar('GET', CIENCIAS)).status, 401);
    esperaErro(await chamar('GET', CIENCIAS, { token: analista }), 403, 'PERFIL_SEM_PERMISSAO');
    esperaErro(await chamar('GET', CIENCIAS, { token: colaborador }), 403, 'PERFIL_SEM_PERMISSAO');
  });

  it('lista quem deu ciência de qual versão, mais recente primeiro, com o autor', async () => {
    const { dados, resumo } = await listar();
    assert.ok(dados.length >= 3);
    assert.equal(resumo.total, await prisma.monitoringAcknowledgement.count());
    assert.equal(resumo.versaoAtual, VERSAO_AVISO);
    const datas = dados.map((c) => Date.parse(c.registradaEm));
    assert.deepEqual(datas, [...datas].sort((a, b) => b - a));
    const colab = dados.find((c) => c.usuario.id === 'u-002');
    assert.ok(colab, 'a ciência que o seed de contrato cria para a conta de teste u-002 aparece');
    assert.equal(colab.versao, VERSAO_AVISO);
    assert.deepEqual(colab.usuario, { id: 'u-002', nome: 'Colaborador', email: 'colaborador@empresa.com', perfil: 'Colaborador', status: 'Ativo' });
    assert.ok(dados.some((c) => c.usuario.id === colabId), 'a ciência registrada pela rota aparece');
    assert.ok(dados.some((c) => c.versao === '2026-10-08'), 'a versão antiga também aparece');
    // Nada de dado sensível da conta na resposta.
    assert.doesNotMatch(JSON.stringify(dados), /senhaHash|\$2[aby]\$/);
  });

  it('filtra por versão e pagina no servidor sem repetir nem pular', async () => {
    const soAntiga = await listar('?versao=2026-10-08');
    assert.ok(soAntiga.dados.length >= 1);
    assert.ok(soAntiga.dados.every((c) => c.versao === '2026-10-08'));
    assert.equal(soAntiga.resumo.total, soAntiga.dados.length);

    const todos = await listar('?tamanho=100');
    const vistos: string[] = [];
    for (let pagina = 1; pagina <= todos.resumo.total; pagina++) {
      const p = await listar(`?pagina=${pagina}&tamanho=1`);
      assert.equal(p.resumo.pagina, pagina);
      assert.equal(p.resumo.tamanho, 1);
      vistos.push(...p.dados.map((c) => c.id));
    }
    assert.deepEqual(vistos, todos.dados.map((c) => c.id));
    assert.equal((await listar(`?pagina=${todos.resumo.total + 1}`)).dados.length, 0);
  });

  it('pendentesVersaoAtual conta só contas Ativo sem ciência da versão atual (Pendente não entra)', async () => {
    const antes = (await listar()).resumo.pendentesVersaoAtual;
    const esperado = await prisma.user.count({ where: { status: 'Ativo', ciencias: { none: { versao: VERSAO_AVISO } } } });
    assert.equal(antes, esperado);
    await criarUsuarioPendente(admin, 'Colaborador', 'b18pendente');
    assert.equal((await listar()).resumo.pendentesVersaoAtual, antes);
    const u = await novoUsuario();
    assert.equal((await listar()).resumo.pendentesVersaoAtual, antes + 1);
    await chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } });
    assert.equal((await listar()).resumo.pendentesVersaoAtual, antes);
  });

  it('parâmetro inválido: 400 com código próprio (inclusive objeto na query)', async () => {
    esperaErro(await chamar('GET', `${CIENCIAS}?pagina=0`, { token: admin }), 400, 'PAGINA_INVALIDA');
    esperaErro(await chamar('GET', `${CIENCIAS}?pagina=abc`, { token: admin }), 400, 'PAGINA_INVALIDA');
    esperaErro(await chamar('GET', `${CIENCIAS}?tamanho=101`, { token: admin }), 400, 'TAMANHO_INVALIDO');
    esperaErro(await chamar('GET', `${CIENCIAS}?versao[$ne]=x`, { token: admin }), 400, 'VERSAO_INVALIDA');
    esperaErro(await chamar('GET', `${CIENCIAS}?versao=a%20b`, { token: admin }), 400, 'VERSAO_INVALIDA');
    esperaErro(await chamar('GET', `${CIENCIAS}?versao=1&versao=2`, { token: admin }), 400, 'VERSAO_INVALIDA');
  });
});

describe('exclusão de usuário', () => {
  // Decisão do Leo (10/10/2026): a ciência é a prova de que a pessoa foi avisada, então a conta
  // que tem ciência não é excluída pela API (409 USUARIO_COM_CIENCIA); a saída é inativar. O
  // Cascade do schema continua só como rede de segurança para exclusão por SQL direto.
  it('conta com ciência registrada: 409 USUARIO_COM_CIENCIA, e a conta e a ciência ficam', async () => {
    const u = await novoUsuario();
    assert.equal((await chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } })).status, 201);
    const r = await chamar('DELETE', `/users/${u.id}`, { token: admin });
    esperaErro(r, 409, 'USUARIO_COM_CIENCIA');
    assert.equal(r.body.mensagem, 'Usuário com ciência registrada do aviso de monitoramento: inative a conta em vez de excluir');
    assert.ok(await prisma.user.findUnique({ where: { id: u.id } }));
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: u.id } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { acao: 'EXCLUIR_USUARIO', detalhe: { startsWith: u.id } } }), 0);
  });

  it('ciência de uma versão antiga também impede a exclusão (qualquer versão é prova do aviso)', async () => {
    const u = await novoUsuario();
    await prisma.monitoringAcknowledgement.create({ data: { userId: u.id, versao: '2026-10-08' } });
    esperaErro(await chamar('DELETE', `/users/${u.id}`, { token: admin }), 409, 'USUARIO_COM_CIENCIA');
  });

  it('a conta com ciência pode ser inativada: perde o acesso e a ciência continua guardada', async () => {
    const u = await novoUsuario();
    assert.equal((await chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } })).status, 201);
    const r = await chamar('PATCH', `/users/${u.id}`, { token: admin, body: { status: 'Inativo' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dados.status, 'Inativo');
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: u.id } }), 1);
    esperaErro(await chamar('GET', AVISO, { token: u.token }), 401, 'USUARIO_INATIVO');
  });

  it('conta sem ciência continua podendo ser excluída', async () => {
    const u = await novoUsuario();
    const r = await chamar('DELETE', `/users/${u.id}`, { token: admin });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await prisma.user.findUnique({ where: { id: u.id } }), null);
  });

  it('ciência gravada durante a exclusão entra na contagem (a conta é travada antes de contar)', async () => {
    const u = await novoUsuario();
    let exclusao: ReturnType<typeof chamar> | undefined;
    // A ciência fica gravada e ainda sem commit enquanto o DELETE chega: sem a trava da linha
    // do usuário, a contagem dava zero e a cascata apagava a ciência ao fim do DELETE.
    await prisma.$transaction(async (tx) => {
      await tx.monitoringAcknowledgement.create({ data: { userId: u.id, versao: VERSAO_AVISO } });
      exclusao = chamar('DELETE', `/users/${u.id}`, { token: admin });
      await new Promise((ok) => setTimeout(ok, 300));
    });
    esperaErro(await exclusao!, 409, 'USUARIO_COM_CIENCIA');
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: u.id } }), 1);
  });

  it('as regras anteriores vêm antes: histórico de campanha e conta inexistente mantêm a resposta', async () => {
    const outro = await novoUsuario('Colaborador');
    assert.equal((await chamar('POST', CIENCIA, { token: outro.token, body: { versao: VERSAO_AVISO } })).status, 201);
    const campanha = await chamar('POST', '/campaigns', {
      token: analista,
      body: { nome: 'Histórico e ciência', destinatario: outro.email, template: 'urgencia' },
    });
    assert.equal(campanha.status, 201, JSON.stringify(campanha.body));
    esperaErro(await chamar('DELETE', `/users/${outro.id}`, { token: admin }), 409, 'USUARIO_COM_HISTORICO');
    esperaErro(await chamar('DELETE', '/users/nao-existe', { token: admin }), 404, 'USUARIO_NAO_ENCONTRADO');
  });

  it('por SQL direto, fora da API, o Cascade do banco ainda leva as ciências (rede de segurança)', async () => {
    const u = await novoUsuario();
    assert.equal((await chamar('POST', CIENCIA, { token: u.token, body: { versao: VERSAO_AVISO } })).status, 201);
    await prisma.$executeRaw`DELETE FROM "User" WHERE id = ${u.id}`;
    assert.equal(await prisma.monitoringAcknowledgement.count({ where: { userId: u.id } }), 0);
    // O registro da auditoria (sem FK) continua.
    assert.equal(await prisma.auditLog.count({ where: { acao: 'REGISTRAR_CIENCIA_MONITORAMENTO', usuarioId: u.id } }), 1);
  });
});

// ---- O aviso e o código não podem divergir --------------------------------------------
// O aviso diz que o agente coleta só programas instalados, sistema operacional e portas
// abertas (com o nome do processo). Este teste lê a configuração que o servidor entrega ao
// osquery e falha se aparecer qualquer tabela fora da lista abaixo. A lista é deste teste de
// propósito (não vem do código): incluir uma consulta nova exige mudar o teste E o aviso.

/** Tabelas do osquery que o aviso cobre. */
const TABELAS_PERMITIDAS = new Set(['programs', 'deb_packages', 'rpm_packages', 'apps', 'os_version', 'listening_ports', 'processes', 'file', 'yara', 'hash']);
/**
 * W02: `file`, `yara` e `hash` só na procura de malware, só nas pastas de risco que o aviso cita
 * (downloads e temporários; a lista é deste teste, não do código) e só com caminho, SHA-256 e
 * regra saindo da estação, e só o que casou (`y.count > 0` ou `h.sha256 IN (...)`).
 */
const TABELAS_ARQUIVOS = new Set(['file', 'yara', 'hash']);
const PASTAS_DO_AVISO = new Set([
  'c:\\users\\%\\downloads\\%%',
  '/home/%/downloads/%%',
  '/root/downloads/%%',
  '/users/%/downloads/%%',
  'c:\\users\\%\\appdata\\local\\temp\\%%',
  'c:\\windows\\temp\\%%',
  '/tmp/%%',
  '/var/tmp/%%',
  '/private/tmp/%%',
  '/private/var/tmp/%%',
]);
const COLUNAS_ARQUIVOS = new Set(['f.path as caminho', 'h.sha256 as sha256', 'y.matches as regras']);
/** Arquivos de regras YARA que o instalador do agente grava (minúsculas, como a consulta é comparada). */
const ARQUIVOS_DE_REGRAS = new Set([
  'c:\\program files\\osquery\\baluarte-yara.yar',
  '/etc/osquery/baluarte-yara.yar',
  '/var/osquery/baluarte-yara.yar',
]);
/** De `processes` só sai o nome do processo dono da porta (pid só para ligar as tabelas). */
const COLUNAS_PROCESSES = { selecionadas: new Set(['name']), ligacao: new Set(['pid']) };
const OPCOES_PERMITIDAS = new Set(['schedule_splay_percent']);
const CHAVES_QUERY = new Set(['query', 'interval', 'snapshot', 'platform']);

/** Tabelas (com o apelido) depois de FROM/JOIN. Recusa junção por vírgula, que esconderia tabelas. */
function tabelasDaQuery(sql: string): { tabela: string; apelido: string | null }[] {
  const s = sql.toLowerCase().replace(/'[^']*'/g, "''");
  assert.doesNotMatch(s, /\b(from|join)\s+\w+(\s+(as\s+)?\w+)?\s*,/, `junção por vírgula não é aceita: ${sql}`);
  const fim = /^(on|where|left|right|inner|outer|cross|join|group|order|limit|union|natural|using)$/;
  const tabelas: { tabela: string; apelido: string | null }[] = [];
  for (const m of s.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_]*)(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/g)) {
    tabelas.push({ tabela: m[1], apelido: m[2] && !fim.test(m[2]) ? m[2] : null });
  }
  return tabelas;
}

describe('a coleta se limita a programas, sistema, portas e malware nas pastas de risco (o aviso e o código não divergem)', () => {
  let config: Record<string, any>;

  before(async () => {
    const inscricao = await chamar('POST', '/agentes/osquery/enroll', {
      body: { enroll_secret: SEGREDO, host_identifier: 'b18-estacao-aviso', host_details: { system_info: { hostname: 'b18-aviso' } } },
    });
    assert.equal(inscricao.status, 200, JSON.stringify(inscricao.body));
    const r = await chamar('POST', '/agentes/osquery/config', { body: { node_key: inscricao.body.node_key } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    config = r.body;
  });

  it('só agenda queries (sem packs, file_paths, decorators, events, configuração yara...) e só a opção de espalhar a execução', () => {
    assert.deepEqual(Object.keys(config).sort(), ['node_invalid', 'options', 'schedule']);
    for (const opcao of Object.keys(config.options)) assert.ok(OPCOES_PERMITIDAS.has(opcao), `opção não coberta pelo aviso: ${opcao}`);
    assert.ok(Object.keys(config.schedule).length > 0);
    for (const [nome, q] of Object.entries<Record<string, unknown>>(config.schedule))
      for (const chave of Object.keys(q)) assert.ok(CHAVES_QUERY.has(chave), `${nome}: chave inesperada ${chave}`);
  });

  it('toda query lê só tabelas permitidas e nunca SELECT *', () => {
    const usadas = new Set<string>();
    for (const [nome, { query }] of Object.entries<{ query: string }>(config.schedule)) {
      // Fora dos literais: o texto das regras YARA (sigrule) tem `*` (any of ($x*)).
      assert.doesNotMatch(query.replace(/'[^']*'/g, "''"), /\*/, `${nome}: SELECT * coletaria colunas que o aviso não cita`);
      const tabelas = tabelasDaQuery(query);
      assert.ok(tabelas.length > 0, `${nome}: nenhuma tabela reconhecida em ${query}`);
      for (const { tabela } of tabelas) {
        assert.ok(TABELAS_PERMITIDAS.has(tabela), `${nome}: a tabela "${tabela}" não está no aviso de monitoramento`);
        usadas.add(tabela);
      }
    }
    // As quatro categorias do aviso estão de fato na configuração.
    assert.ok(['programs', 'deb_packages', 'rpm_packages', 'apps'].some((t) => usadas.has(t)));
    assert.ok(usadas.has('os_version'));
    assert.ok(usadas.has('listening_ports'));
    assert.ok(usadas.has('yara') && usadas.has('hash') && usadas.has('file'));
  });

  it('W02: file, yara e hash só na procura de malware, só nas pastas de risco do aviso, só caminho/SHA-256/regra e só o que casou', () => {
    let consultasDeArquivo = 0;
    for (const [nome, { query }] of Object.entries<{ query: string }>(config.schedule)) {
      const tabelas = tabelasDaQuery(query).map((t) => t.tabela);
      const deArquivo = tabelas.some((t) => TABELAS_ARQUIVOS.has(t));
      assert.equal(deArquivo, QUERIES[nome] === undefined && /^baluarte_malware_(yara|hash)_(windows|linux|darwin)$/.test(nome), `${nome}: tabela de arquivo fora da procura de malware`);
      if (!deArquivo) continue;
      consultasDeArquivo++;
      assert.ok(tabelas.every((t) => TABELAS_ARQUIVOS.has(t)), `${nome}: ${tabelas.join(', ')}`);
      const ramos = query.replace(/;$/, '').split(' UNION ALL ');
      for (const ramo of ramos) {
        const s = ramo.toLowerCase();
        const colunas = s.slice(s.indexOf('select') + 'select'.length, s.indexOf(' from ')).split(',').map((c) => c.trim());
        for (const c of colunas) assert.ok(COLUNAS_ARQUIVOS.has(c), `${nome}: coluna "${c}" não está no aviso`);
        // A sentinela da YARA varre só o arquivo de regras que o instalador gravou (o próprio Baluarte).
        const sentinela = /f\.path = '([^']*)'/.exec(s);
        if (sentinela) {
          assert.ok(tabelas.includes('yara'), `${nome}: caminho exato só na sentinela da YARA`);
          assert.ok(ARQUIVOS_DE_REGRAS.has(sentinela[1]!), `${nome}: arquivo fora do Baluarte: ${sentinela[1]}`);
          assert.ok(!/ like /.test(s), `${nome}: a sentinela não varre pasta`);
          continue;
        }
        const padroes = [...s.matchAll(/f\.path like '([^']*)'/g)].map((m) => m[1]);
        assert.equal(padroes.length, 1, `${nome}: cada ramo com um padrão de pasta`);
        assert.ok(PASTAS_DO_AVISO.has(padroes[0]), `${nome}: pasta fora do aviso: ${padroes[0]}`);
        assert.match(s, /f\.size <= 52428800/, `${nome}: sem o limite de 50 MB do aviso`);
        if (tabelas.includes('yara')) assert.match(s, /y\.count > 0/, `${nome}: o YARA tem de filtrar na estação`);
        else assert.match(s, /h\.sha256 in \('[0-9a-f]{64}'/, `${nome}: o hash tem de filtrar na estação`);
      }
    }
    // As duas detecções nas três plataformas.
    assert.equal(consultasDeArquivo, 6);
  });

  it('de processes sai só o nome do processo da porta (pid só na ligação, todas as colunas qualificadas)', () => {
    for (const [nome, { query }] of Object.entries<{ query: string }>(config.schedule)) {
      const tabelas = tabelasDaQuery(query);
      const processes = tabelas.find((t) => t.tabela === 'processes');
      if (!processes) continue;
      assert.ok(tabelas.some((t) => t.tabela === 'listening_ports'), `${nome}: processes só junto das portas`);
      assert.ok(processes.apelido, `${nome}: processes precisa de apelido para conferir as colunas`);
      const s = query.toLowerCase();
      const lista = s.slice(s.indexOf('select') + 'select'.length, s.indexOf(' from ')).replace(/^\s*distinct\s+/, '');
      for (const item of lista.split(',').map((i) => i.trim())) {
        const m = item.match(/^([a-z_]+)\.([a-z_]+)(\s+as\s+[a-z_]+)?$/);
        assert.ok(m, `${nome}: coluna sem tabela na consulta com processes: "${item}"`);
        if (m[1] === processes.apelido) assert.ok(COLUNAS_PROCESSES.selecionadas.has(m[2]), `${nome}: processes.${m[2]} não está no aviso`);
      }
      for (const m of s.matchAll(new RegExp(`\\b${processes.apelido}\\.([a-z_]+)`, 'g')))
        assert.ok(COLUNAS_PROCESSES.selecionadas.has(m[1]) || COLUNAS_PROCESSES.ligacao.has(m[1]), `${nome}: processes.${m[1]}`);
    }
  });

  it('a frequência do aviso é a da configuração entregue em produção (B08: portas, programas e sistema)', async () => {
    const ambiente = { NODE_ENV: process.env.NODE_ENV, OSQUERY_INTERVALO_S: process.env.OSQUERY_INTERVALO_S };
    process.env.NODE_ENV = 'production';
    delete process.env.OSQUERY_INTERVALO_S;
    try {
      const inscricao = await chamar('POST', '/agentes/osquery/enroll', {
        body: { enroll_secret: SEGREDO, host_identifier: 'b18-estacao-frequencia', host_details: {} },
      });
      const r = await chamar('POST', '/agentes/osquery/config', { body: { node_key: inscricao.body.node_key } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const porCategoria = new Map<string, Set<number>>();
      for (const [nome, q] of Object.entries<{ interval: number }>(r.body.schedule)) {
        const categoria = QUERIES[nome]?.categoria ?? (nome.startsWith('baluarte_malware_') ? 'arquivos' : assert.fail(`consulta desconhecida: ${nome}`));
        porCategoria.set(categoria, (porCategoria.get(categoria) ?? new Set()).add(q.interval));
      }
      const frase = (categoria: string) => {
        const intervalos = [...(porCategoria.get(categoria) ?? [])];
        assert.equal(intervalos.length, 1, `${categoria}: um intervalo só por categoria`);
        return duracaoPorExtenso(intervalos[0]);
      };
      // As 3 frases da seção 2 do texto do Leo (19/10/2026).
      const itens = TEXTO_AVISO.secoes.find((s) => s.id === 'coletado')!.itens;
      const item = (inicio: string) => itens.find((i) => i.startsWith(inicio)) ?? assert.fail(`sem o item "${inicio}"`);
      assert.ok(item('Programas instalados:').endsWith(`A coleta ocorre a cada ${frase('programas')}.`), item('Programas instalados:'));
      assert.ok(item('Sistema operacional:').endsWith(`A verificação ocorre a cada ${frase('sistema')}.`), item('Sistema operacional:'));
      assert.ok(item('Portas de rede:').endsWith(`A verificação ocorre a cada ${frase('portas')}.`), item('Portas de rede:'));
      assert.ok(item('Arquivos maliciosos em pastas de risco:').endsWith(`A verificação ocorre a cada ${frase('arquivos')}.`), item('Arquivos maliciosos em pastas de risco:'));
      // Os valores de hoje (B08 e W02), na grafia do texto, para o texto não mudar sem ninguém perceber.
      assert.deepEqual([frase('portas'), frase('programas'), frase('sistema'), frase('arquivos')], ['15 minutos', '1 hora', '6 horas', '2 horas']);
      // A variação citada ("em até cerca de 10%") é o splay entregue ao agente.
      const splay = r.body.options.schedule_splay_percent as number;
      const observacoes = TEXTO_AVISO.secoes.find((s) => s.id === 'coletado')!.observacoes;
      assert.ok(observacoes.some((o) => o.includes(`(em até cerca de ${splay}%)`)), observacoes.join(' | '));
      assert.equal(splay, 10);
    } finally {
      process.env.NODE_ENV = ambiente.NODE_ENV;
      if (ambiente.OSQUERY_INTERVALO_S !== undefined) process.env.OSQUERY_INTERVALO_S = ambiente.OSQUERY_INTERVALO_S;
    }
  });

  it('o servidor não tem consulta sob demanda (distributed): nada além da configuração agendada chega ao agente', async () => {
    for (const rota of ['/agentes/osquery/distributed_read', '/agentes/osquery/distributed/read', '/agentes/osquery/carve'])
      assert.equal((await chamar('POST', rota, { body: {} })).status, 404, rota);
  });

  it('o conferidor pega o que deveria pegar (tabela fora da lista, vírgula, coluna do processo)', () => {
    assert.deepEqual(tabelasDaQuery('SELECT path FROM file WHERE 1'), [{ tabela: 'file', apelido: null }]);
    assert.deepEqual(
      tabelasDaQuery('SELECT lp.port, p.cmdline FROM listening_ports lp LEFT JOIN processes AS p ON p.pid = lp.pid'),
      [
        { tabela: 'listening_ports', apelido: 'lp' },
        { tabela: 'processes', apelido: 'p' },
      ],
    );
    assert.throws(() => tabelasDaQuery('SELECT name FROM programs, users'));
    assert.deepEqual(tabelasDaQuery("SELECT name FROM (SELECT name FROM chrome_extensions) WHERE name = 'from x'").map((t) => t.tabela), [
      'chrome_extensions',
    ]);
  });
});

describe('cópia do texto no mock do frontend', () => {
  // O texto mora no model do backend (com a frequência calculada); o mock do frontend guarda
  // uma cópia literal para a demonstração sem API. Mudou o texto, este teste falha até a cópia
  // (baluarte-frontend/src/mocks/data.ts, MOCK_MONITORING_NOTICE) ser atualizada.
  const arquivo = new URL('../../baluarte-frontend/src/mocks/data.ts', import.meta.url);

  it('é igual ao texto servido pela API, na mesma ordem, com a mesma versão e o mesmo rascunho', { skip: !existsSync(arquivo) }, () => {
    const fonte = readFileSync(arquivo, 'utf8');
    const inicio = fonte.indexOf('export const MOCK_MONITORING_NOTICE');
    assert.ok(inicio >= 0, 'MOCK_MONITORING_NOTICE não encontrado');
    const corpo = fonte.slice(fonte.indexOf('= {', inicio), fonte.indexOf('\n};', inicio));
    assert.match(corpo, new RegExp(`draft: ${AVISO_RASCUNHO},`));
    const textos = Array.from(corpo.matchAll(/'([^']*)'/g), (m) => m[1]);
    const esperado = [
      VERSAO_AVISO,
      TEXTO_AVISO.titulo,
      TEXTO_AVISO.introducao,
      ...TEXTO_AVISO.secoes.flatMap((sec) => [sec.id, sec.titulo, ...sec.paragrafos, ...sec.itens, ...sec.observacoes]),
    ];
    assert.deepEqual(textos, esperado);
  });
});

describe('duracaoPorExtenso', () => {
  it('escreve horas, minutos e segundos no singular e no plural', () => {
    assert.equal(duracaoPorExtenso(3600), '1 hora');
    assert.equal(duracaoPorExtenso(21600), '6 horas');
    assert.equal(duracaoPorExtenso(900), '15 minutos');
    assert.equal(duracaoPorExtenso(60), '1 minuto');
    assert.equal(duracaoPorExtenso(75), '75 segundos');
  });
});
