// Alertas automaticos por e-mail (W04, US-013): regras do usuario (validacao, RBAC, dono, teto
// com rajada paralela), disparo por tipo de evento, dedup, agrupamento por janela, opt-in pela
// preferencia "Alertas por e-mail", falha de envio que nunca derruba quem chamou, e o sino.
// A avaliacao e chamada direto (avaliarAlertas(agora)) para controlar o relogio; os e-mails
// sao lidos da caixa em memoria. Banco isolado (ver helpers.ts).
import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  ADMIN,
  ANALISTA,
  SENHA_CONTA,
  chamar,
  criarUsuario,
  encerrarServidor,
  esperaErro,
  iniciarServidor,
  login,
  prepararBanco,
} from './helpers.js';

prepararBanco(import.meta.url);

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/config/db.js');
const { caixaDeSaida } = await import('../src/config/email.js');
const { avaliarAlertas, aguardarAlertas, liberarProximaLeitura, solicitarAvaliacao, iniciarAvaliacaoAutomatica, avaliacaoAutomaticaLigada } = await import('../src/services/disparoAlerta.service.js');
const { janelaOfflineS } = await import('../src/services/estacao.service.js');
const { JANELA_ENVIO_ALERTA_MS, MAX_REGRAS_POR_USUARIO } = await import('../src/models/alerta.model.js');

let admin = '';
let analista = '';
let ativoId = '';
let scanId = '';

const MINUTO = 60 * 1000;
const depois = (base: Date, ms: number) => new Date(base.getTime() + ms);

/** Operador novo, logado, com a regra pedida. */
async function operadorComRegra(prefixo: string, regra: Record<string, unknown>) {
  const conta = await criarUsuario(admin, 'Analista', prefixo);
  const token = await login(conta.email, SENHA_CONTA);
  const r = await chamar('POST', '/alertas', { token, body: { canal: 'EMAIL', ...regra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...conta, token, regraId: r.body.dados.id as string };
}

/** So os e-mails de alerta (o convite da conta tambem cai na caixa de cada usuario novo). */
const emailsPara = (email: string) =>
  caixaDeSaida.filter((e) => e.para.toLowerCase() === email.toLowerCase() && /^\[Baluarte\] .*alertas? disparados?/i.test(e.assunto));

/** Avalia e espera tambem qualquer avaliacao em segundo plano que uma rota tenha pedido. */
async function avaliar(agora: Date) {
  await aguardarAlertas();
  const r = await avaliarAlertas(agora);
  await aguardarAlertas();
  return r;
}

async function criarAchado(cvss: number, descricao: string, evidencia = 'payload secreto da evidencia') {
  return prisma.finding.create({
    data: {
      scanId,
      categoriaOwasp: 'A03:2021 - Injection',
      cvss,
      severidade: cvss >= 9 ? 'Crítico' : cvss >= 7 ? 'Alto' : cvss >= 4 ? 'Médio' : 'Baixo',
      descricao,
      evidencia,
      criadoEm: new Date(),
    },
  });
}

before(async () => {
  await iniciarServidor(app);
  admin = await login(ADMIN.email, ADMIN.senha);
  analista = await login(ANALISTA.email, ANALISTA.senha);
  const ativo = await prisma.asset.create({ data: { nome: 'Portal RH', host: `portal-${Date.now()}.empresa.com`, tipo: 'Aplicacao' } });
  ativoId = ativo.id;
  scanId = (await prisma.scan.create({ data: { assetId: ativoId, status: 'CONCLUIDA', concluidoEm: new Date() } })).id;
});

after(async () => {
  await aguardarAlertas();
  await encerrarServidor();
});

describe('Regras de alerta (US-013, cenarios 1 e 3)', () => {
  it('cria a regra com a mensagem do DRS e ela aparece ativa na listagem do dono', async () => {
    const r = await chamar('POST', '/alertas', {
      token: analista,
      body: { nome: 'CVSS crítico', tipoEvento: 'CVSS_MINIMO', limiar: 9, canal: 'EMAIL' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.mensagem, 'Alerta configurado com sucesso. Você será notificado quando a condição for atingida.');
    assert.equal(r.body.dados.ativo, true);
    assert.equal(r.body.dados.limiar, 9);
    assert.equal(r.body.dados.disparos, 0);
    const lista = await chamar('GET', '/alertas', { token: analista });
    assert.ok(lista.body.dados.some((a: { id: string }) => a.id === r.body.dados.id));
    // Outro operador nao ve nem mexe na regra.
    const doAdmin = await chamar('GET', '/alertas', { token: admin });
    assert.ok(!doAdmin.body.dados.some((a: { id: string }) => a.id === r.body.dados.id));
    esperaErro(await chamar('PATCH', `/alertas/${r.body.dados.id}`, { token: admin, body: { ativo: false } }), 404, 'ALERTA_NAO_ENCONTRADO');
    esperaErro(await chamar('DELETE', `/alertas/${r.body.dados.id}`, { token: admin }), 404, 'ALERTA_NAO_ENCONTRADO');
    const trilha = await prisma.auditLog.findMany({ where: { acao: 'CRIAR_ALERTA' } });
    assert.ok(trilha.some((t) => t.detalhe?.includes('CVSS crítico')));
  });

  it('limiar vazio ou fora da faixa nao salva e devolve a mensagem do DRS', async () => {
    for (const limiar of [undefined, null, '', 'nove', 0, 10.5, -1]) {
      const r = await chamar('POST', '/alertas', { token: analista, body: { nome: 'x', tipoEvento: 'CVSS_MINIMO', limiar } });
      esperaErro(r, 400, 'LIMIAR_INVALIDO');
      assert.equal(r.body.mensagem, 'Informe um valor numérico válido para o limiar.');
    }
    for (const limiar of [0, 0.5, 101]) {
      esperaErro(await chamar('POST', '/alertas', { token: analista, body: { nome: 'x', tipoEvento: 'TAXA_CLIQUE', limiar } }), 400, 'LIMIAR_INVALIDO');
    }
  });

  it('valida nome, tipo de evento e canal, nessa ordem', async () => {
    esperaErro(await chamar('POST', '/alertas', { token: analista, body: { tipoEvento: 'CVSS_MINIMO', limiar: 9 } }), 400, 'NOME_OBRIGATORIO');
    esperaErro(await chamar('POST', '/alertas', { token: analista, body: { nome: 'n'.repeat(81), tipoEvento: 'CVSS_MINIMO', limiar: 9 } }), 400, 'NOME_INVALIDO');
    esperaErro(await chamar('POST', '/alertas', { token: analista, body: { nome: 'x', tipoEvento: 'QUALQUER', limiar: 9 } }), 400, 'TIPO_EVENTO_INVALIDO');
    esperaErro(await chamar('POST', '/alertas', { token: analista, body: { nome: 'x', tipoEvento: 'CVSS_MINIMO', limiar: 9, canal: 'SMS' } }), 400, 'CANAL_INVALIDO');
  });

  it('tipo sem limiar ignora o valor enviado; limiar e arredondado a uma casa', async () => {
    const r = await chamar('POST', '/alertas', { token: analista, body: { nome: 'Malware', tipoEvento: 'ARQUIVO_MALICIOSO', limiar: 42 } });
    assert.equal(r.status, 201);
    assert.equal(r.body.dados.limiar, null);
    const t = await chamar('POST', '/alertas', { token: analista, body: { nome: 'Clique', tipoEvento: 'TAXA_CLIQUE', limiar: 33.33 } });
    assert.equal(t.body.dados.limiar, 33.3);
  });

  it('pausa, reativa e exclui a propria regra (com auditoria)', async () => {
    const r = await chamar('POST', '/alertas', { token: analista, body: { nome: 'Offline', tipoEvento: 'ESTACAO_OFFLINE' } });
    const id = r.body.dados.id;
    esperaErro(await chamar('PATCH', `/alertas/${id}`, { token: analista, body: { ativo: 'nao' } }), 400, 'ATIVO_INVALIDO');
    esperaErro(await chamar('PATCH', '/alertas/id%20invalido', { token: analista, body: { ativo: false } }), 400, 'ALERTA_ID_INVALIDO');
    const p = await chamar('PATCH', `/alertas/${id}`, { token: analista, body: { ativo: false } });
    assert.equal(p.status, 200);
    assert.equal(p.body.dados.ativo, false);
    assert.equal((await chamar('PATCH', `/alertas/${id}`, { token: analista, body: { ativo: true } })).body.dados.ativo, true);
    assert.equal((await chamar('DELETE', `/alertas/${id}`, { token: analista })).status, 200);
    esperaErro(await chamar('DELETE', `/alertas/${id}`, { token: analista }), 404, 'ALERTA_NAO_ENCONTRADO');
    for (const acao of ['PAUSAR_ALERTA', 'ATIVAR_ALERTA', 'EXCLUIR_ALERTA'])
      assert.ok(await prisma.auditLog.findFirst({ where: { acao } }), acao);
  });

  it('so Administrador e Analista: Colaborador recebe 403 e sem token 401', async () => {
    const colab = await criarUsuario(admin, 'Colaborador', 'alerta-colab');
    const token = await login(colab.email, SENHA_CONTA);
    for (const [metodo, rota] of [['GET', '/alertas'], ['POST', '/alertas'], ['GET', '/alertas/disparos'], ['POST', '/alertas/disparos/lidos']] as const) {
      const body = metodo === 'POST' ? {} : undefined;
      assert.equal((await chamar(metodo, rota, { token, body })).status, 403, `${metodo} ${rota}`);
      assert.equal((await chamar(metodo, rota, { body })).status, 401, `${metodo} ${rota} sem token`);
    }
  });

  it(`teto de ${MAX_REGRAS_POR_USUARIO} regras por usuario vale com rajada paralela`, async () => {
    const conta = await criarUsuario(admin, 'Analista', 'alerta-teto');
    const token = await login(conta.email, SENHA_CONTA);
    const respostas = await Promise.all(
      Array.from({ length: MAX_REGRAS_POR_USUARIO + 6 }, (_, i) =>
        chamar('POST', '/alertas', { token, body: { nome: `r${i}`, tipoEvento: 'ARQUIVO_MALICIOSO' } }),
      ),
    );
    assert.equal(respostas.filter((r) => r.status === 201).length, MAX_REGRAS_POR_USUARIO);
    for (const r of respostas.filter((x) => x.status !== 201)) esperaErro(r, 409, 'LIMITE_ALERTAS');
    assert.equal(await prisma.alertRule.count({ where: { usuarioId: conta.id } }), MAX_REGRAS_POR_USUARIO);
  });
});

describe('Disparo de CVSS: e-mail, dedup e agrupamento por janela (US-013, cenario 2)', () => {
  it('achado novo >= limiar manda um e-mail com ativo, descricao, nota e link; nunca a evidencia', async () => {
    const op = await operadorComRegra('alerta-cvss', { nome: 'Crítico no portal', tipoEvento: 'CVSS_MINIMO', limiar: 9 });
    const t0 = new Date(Date.now() + 1000);
    const grave = await criarAchado(9.8, 'SQL Injection no login');
    await criarAchado(5.0, 'Cabeçalho ausente');

    const r1 = await avaliar(t0);
    assert.ok(r1.enviados >= 1);
    const emails = emailsPara(op.email);
    assert.equal(emails.length, 1, 'um e-mail so');
    const [email] = emails;
    assert.equal(email.assunto, '[Baluarte] Alerta disparado: Crítico no portal');
    assert.match(email.texto, /CVSS 9\.8: SQL Injection no login \(ativo Portal RH, portal-/);
    assert.ok(email.texto.includes(`http://localhost:5173/vulnerabilities/${grave.id}`));
    assert.ok(!email.texto.includes('Cabeçalho ausente'), 'abaixo do limiar nao dispara');
    assert.ok(!email.texto.includes('payload secreto'), 'a evidencia nunca vai no e-mail');

    // Dedup: avaliar de novo nao cria disparo nem e-mail.
    await avaliar(depois(t0, JANELA_ENVIO_ALERTA_MS * 2));
    assert.equal(emailsPara(op.email).length, 1);
    assert.equal(await prisma.alertFiring.count({ where: { regraId: op.regraId } }), 1);

    // Agrupamento: dois achados novos dentro da janela esperam e saem juntos num resumo so.
    const t1 = depois(t0, JANELA_ENVIO_ALERTA_MS * 3);
    await criarAchado(9.1, 'XSS armazenado');
    await avaliar(t1);
    await criarAchado(9.3, 'RCE no upload');
    await avaliar(depois(t1, MINUTO));
    assert.equal(emailsPara(op.email).length, 2, 'o primeiro sai na hora');
    await avaliar(depois(t1, 2 * MINUTO));
    assert.equal(emailsPara(op.email).length, 2, 'o segundo espera a janela');
    await avaliar(depois(t1, JANELA_ENVIO_ALERTA_MS + MINUTO));
    const ultimos = emailsPara(op.email);
    assert.equal(ultimos.length, 3);
    assert.ok(ultimos[2].texto.includes('RCE no upload'));
    assert.ok(!ultimos[2].texto.includes('XSS armazenado'), 'o que ja saiu nao repete');
  });

  it('dois disparos na mesma rodada viram um e-mail so, com os dois itens', async () => {
    const op = await operadorComRegra('alerta-lote', { nome: 'Lote', tipoEvento: 'CVSS_MINIMO', limiar: 9.5 });
    await criarAchado(9.6, 'Primeiro do lote');
    await criarAchado(9.7, 'Segundo do lote');
    await avaliar(new Date(Date.now() + 1000));
    const emails = emailsPara(op.email);
    assert.equal(emails.length, 1);
    assert.equal(emails[0].assunto, '[Baluarte] 2 alertas disparados');
    assert.ok(emails[0].texto.includes('Primeiro do lote') && emails[0].texto.includes('Segundo do lote'));
  });

  it('achado anterior a regra, achado resolvido e regra pausada nao disparam', async () => {
    const antigo = await criarAchado(9.9, 'Antes da regra');
    await prisma.finding.update({ where: { id: antigo.id }, data: { criadoEm: new Date(Date.now() - 60 * MINUTO) } });
    const op = await operadorComRegra('alerta-filtros', { nome: 'Filtros', tipoEvento: 'CVSS_MINIMO', limiar: 9.9 });
    const resolvido = await criarAchado(9.9, 'Já resolvido');
    await prisma.finding.update({ where: { id: resolvido.id }, data: { status: 'Resolvida' } });
    await avaliar(new Date(Date.now() + 1000));
    assert.equal(await prisma.alertFiring.count({ where: { regraId: op.regraId } }), 0);

    await chamar('PATCH', `/alertas/${op.regraId}`, { token: op.token, body: { ativo: false } });
    await criarAchado(9.9, 'Com a regra pausada');
    await avaliar(new Date(Date.now() + 2000));
    assert.equal(await prisma.alertFiring.count({ where: { regraId: op.regraId } }), 0);
    assert.equal(emailsPara(op.email).length, 0);
  });
});

describe('Opt-in, privacidade e falha de envio', () => {
  it('quem desligou "Alertas por e-mail" ve no sino, mas nao recebe e-mail; o corpo nao leva o nome do arquivo', async () => {
    const fora = await operadorComRegra('alerta-optout', { nome: 'Malware', tipoEvento: 'ARQUIVO_MALICIOSO' });
    const dentro = await operadorComRegra('alerta-optin', { nome: 'Malware', tipoEvento: 'ARQUIVO_MALICIOSO' });
    const pref = await chamar('PUT', '/configuracoes/notificacoes', { token: fora.token, body: { alertasEmail: false } });
    assert.equal(pref.status, 200);

    await prisma.fileScan.create({
      data: {
        userId: dentro.id,
        nome: 'folha-de-pagamento-diretoria.xlsx',
        tamanho: 10,
        sha256: randomBytes(32).toString('hex'),
        resultado: 'AMEACA',
        ameaca: 'Win.Test.EICAR_HDB-1',
      },
    });
    await avaliar(new Date(Date.now() + 1000));

    assert.equal(emailsPara(fora.email).length, 0, 'opt-out: nenhum e-mail');
    const disparo = await prisma.alertFiring.findFirstOrThrow({ where: { regraId: fora.regraId } });
    assert.equal(disparo.envio, 'DISPENSADO');
    const sino = await chamar('GET', '/alertas/disparos', { token: fora.token });
    assert.equal(sino.status, 200);
    assert.equal(sino.body.resumo.naoLidos, 1);
    assert.equal(sino.body.dados[0].titulo, 'Arquivo malicioso detectado: Win.Test.EICAR_HDB-1');
    assert.equal(sino.body.dados[0].nomeAlerta, 'Malware');

    const [email] = emailsPara(dentro.email);
    assert.ok(email, 'opt-in recebe');
    assert.ok(email.texto.includes('Arquivo malicioso detectado: Win.Test.EICAR_HDB-1'));
    assert.ok(!email.texto.includes('folha-de-pagamento'), 'nome do arquivo nao vai no e-mail');
    assert.ok(!email.texto.includes(dentro.email), 'nem o e-mail de quem enviou');

    // Religar nao manda o que foi dispensado.
    await chamar('PUT', '/configuracoes/notificacoes', { token: fora.token, body: { alertasEmail: true } });
    await avaliar(new Date(Date.now() + JANELA_ENVIO_ALERTA_MS * 2));
    assert.equal(emailsPara(fora.email).length, 0);

    const lidos = await chamar('POST', '/alertas/disparos/lidos', { token: fora.token });
    assert.equal(lidos.body.dados.marcados, 1);
    assert.equal((await chamar('GET', '/alertas/disparos', { token: fora.token })).body.resumo.naoLidos, 0);
    await aguardarAlertas();
  });

  it('falha no envio vai para o log, nunca lanca, tenta de novo depois da janela e desiste em 3', async () => {
    const op = await operadorComRegra('alerta-falha', { nome: 'Clique alto', tipoEvento: 'TAXA_CLIQUE', limiar: 50 });
    const campanha = await prisma.campaign.create({ data: { nome: 'Bônus de fim de ano', template: 'urgencia', status: 'ATIVA' } });
    const agoraReal = new Date();
    const alvos = await Promise.all([criarUsuario(admin, 'Colaborador', 'alvo-a'), criarUsuario(admin, 'Colaborador', 'alvo-b')]);
    await prisma.campaignEvent.createMany({
      data: alvos.map((a, i) => ({
        id: randomUUID(),
        campaignId: campanha.id,
        userId: a.id,
        destinatario: a.email,
        enviadoEm: agoraReal,
        clicadoEm: i === 0 ? new Date(agoraReal.getTime() + 500) : null,
      })),
    });

    const original = caixaDeSaida.push;
    let tentativas = 0;
    caixaDeSaida.push = function (this: typeof caixaDeSaida, ...itens: typeof caixaDeSaida) {
      if (itens.some((e) => e.para.toLowerCase() === op.email.toLowerCase())) {
        tentativas += 1;
        throw new Error('SMTP fora do ar (simulado)');
      }
      return original.apply(this, itens);
    };
    const erros = mock.method(console, 'error', () => {});
    try {
      const t0 = new Date(Date.now() + 1000);
      const r = await avaliar(t0);
      assert.ok(r.falhas >= 1, 'a falha e contada, sem lancar');
      let disparo = await prisma.alertFiring.findFirstOrThrow({ where: { regraId: op.regraId } });
      assert.equal(disparo.titulo, 'Taxa de clique de 50% na campanha Bônus de fim de ano (1 de 2 destinatários)');
      assert.equal(disparo.envio, 'PENDENTE');
      assert.equal(disparo.tentativas, 1);

      await avaliar(depois(t0, MINUTO)); // dentro da janela: nao tenta
      assert.equal(tentativas, 1);
      await avaliar(depois(t0, JANELA_ENVIO_ALERTA_MS + MINUTO));
      await avaliar(depois(t0, 2 * JANELA_ENVIO_ALERTA_MS + 2 * MINUTO));
      await avaliar(depois(t0, 3 * JANELA_ENVIO_ALERTA_MS + 3 * MINUTO));
      assert.equal(tentativas, 3, 'desiste depois de 3 tentativas');
      disparo = await prisma.alertFiring.findFirstOrThrow({ where: { regraId: op.regraId } });
      assert.equal(disparo.envio, 'FALHOU');
      assert.ok(erros.mock.calls.some((c) => String(c.arguments[0]).includes('[alertas] e-mail de alerta não enviado')));
      // O log nao leva o destinatario.
      assert.ok(!erros.mock.calls.some((c) => c.arguments.map(String).join(' ').includes(op.email)));
    } finally {
      caixaDeSaida.push = original;
      erros.mock.restore();
    }
    assert.equal(emailsPara(op.email).length, 0);
  });
});

describe('Avaliacao em segundo plano (sem timer)', () => {
  it('a leitura do sino avalia e manda o e-mail sem ninguem chamar avaliarAlertas', async () => {
    const op = await operadorComRegra('alerta-sino', { nome: 'Pelo sino', tipoEvento: 'CVSS_MINIMO', limiar: 10 });
    await criarAchado(10, 'Achado nota dez');
    await aguardarAlertas();
    liberarProximaLeitura();
    const r = await chamar('GET', '/alertas/disparos', { token: op.token });
    assert.equal(r.status, 200, 'a resposta nao espera a avaliacao');
    await aguardarAlertas();
    assert.ok(emailsPara(op.email).some((e) => e.texto.includes('Achado nota dez')));
    const depoisDoSino = await chamar('GET', '/alertas/disparos', { token: op.token });
    assert.ok(depoisDoSino.body.dados.some((d: { titulo: string }) => d.titulo.includes('Achado nota dez')));
  });

  it('worker do servidor: ligado por padrao, ALERTAS_AVALIACAO_AUTOMATICA=0 desliga', async () => {
    const antes = process.env.ALERTAS_AVALIACAO_AUTOMATICA;
    const logs = mock.method(console, 'log', () => {});
    try {
      delete process.env.ALERTAS_AVALIACAO_AUTOMATICA;
      assert.equal(avaliacaoAutomaticaLigada(), true);
      const parar = iniciarAvaliacaoAutomatica();
      parar();
      await aguardarAlertas();
      for (const v of ['0', 'false']) {
        process.env.ALERTAS_AVALIACAO_AUTOMATICA = v;
        assert.equal(avaliacaoAutomaticaLigada(), false);
      }
      iniciarAvaliacaoAutomatica()();
      assert.ok(logs.mock.calls.some((c) => String(c.arguments[0]).includes('avaliacao automatica desligada')));
    } finally {
      if (antes === undefined) delete process.env.ALERTAS_AVALIACAO_AUTOMATICA;
      else process.env.ALERTAS_AVALIACAO_AUTOMATICA = antes;
      logs.mock.restore();
    }
  });

  it('falha dentro da avaliacao em segundo plano vai para o log e nunca rejeita', async () => {
    const original = prisma.$executeRaw;
    const erros = mock.method(console, 'error', () => {});
    // Banco recusando a avaliacao (simulado so nesta chamada).
    (prisma as unknown as { $executeRaw: unknown }).$executeRaw = () => Promise.reject(new Error('banco fora (simulado)'));
    try {
      solicitarAvaliacao('evento');
      await aguardarAlertas();
      assert.ok(erros.mock.calls.some((c) => String(c.arguments[0]).includes('[alertas] falha na avaliação')));
    } finally {
      (prisma as unknown as { $executeRaw: unknown }).$executeRaw = original;
      erros.mock.restore();
    }
  });
});

describe('Malware na estacao (W02)', () => {
  it('deteccao do agente dispara ARQUIVO_MALICIOSO sem o caminho do arquivo', async () => {
    const op = await operadorComRegra('alerta-ameaca', { nome: 'Malware na máquina', tipoEvento: 'ARQUIVO_MALICIOSO' });
    const ativo = await prisma.asset.create({ data: { nome: 'pc-financeiro', host: `pc-fin-${Date.now()}.empresa.com`, tipo: 'Estação de trabalho' } });
    const estacao = await prisma.workstation.create({
      data: { assetId: ativo.id, hostIdentifier: randomUUID(), nodeKeyHash: randomBytes(32).toString('hex'), sistema: 'Windows 11' },
    });
    await prisma.workstationThreat.create({
      data: { workstationId: estacao.id, deteccao: 'YARA', caminho: 'C:\Users\maria.souza\Downloads\nota.lnk', regras: 'BaluarteLnkBase64' },
    });
    await avaliar(new Date(Date.now() + 1000));
    const [email] = emailsPara(op.email);
    assert.ok(email, 'recebe o alerta');
    assert.ok(email.texto.includes('Arquivo malicioso detectado na estação pc-financeiro: BaluarteLnkBase64'));
    assert.ok(email.texto.includes(`/stations/${estacao.id}`));
    assert.ok(!email.texto.includes('maria.souza'), 'o caminho (com o nome da pessoa) nao vai no e-mail');
  });
});

describe('Estacao offline', () => {
  it('dispara uma vez por queda que comeca depois da regra; queda anterior nao dispara', async () => {
    const janelaMs = janelaOfflineS() * 1000;
    const criarEstacao = async (nome: string, vistaEm: Date) => {
      const ativo = await prisma.asset.create({
        data: { nome, host: `${nome}-${Date.now()}.empresa.com`, tipo: 'Estação de trabalho' },
      });
      return prisma.workstation.create({
        data: { assetId: ativo.id, hostIdentifier: randomUUID(), nodeKeyHash: randomBytes(32).toString('hex'), sistema: 'Ubuntu 24.04', vistaEm },
      });
    };
    const antiga = await criarEstacao('caiu-antes', new Date(Date.now() - janelaMs - 10 * MINUTO));
    const op = await operadorComRegra('alerta-offline', { nome: 'Estação caiu', tipoEvento: 'ESTACAO_OFFLINE' });
    const nova = await criarEstacao('cai-depois', new Date(Date.now() + 1000));

    const t = depois(new Date(), janelaMs + 5 * MINUTO);
    await avaliar(t);
    // Estacoes de outros testes deste arquivo tambem caem no relogio adiantado: olha so as daqui.
    const destas = { regraId: op.regraId, link: { in: [`/stations/${nova.id}`, `/stations/${antiga.id}`] } };
    const disparos = await prisma.alertFiring.findMany({ where: destas });
    assert.equal(disparos.length, 1);
    assert.equal(disparos[0].link, `/stations/${nova.id}`);
    await avaliar(depois(t, JANELA_ENVIO_ALERTA_MS * 2));
    assert.equal(await prisma.alertFiring.count({ where: destas }), 1, 'a mesma queda nao dispara de novo');
    assert.match(emailsPara(op.email)[0].texto, /Estação offline: cai-depois/);
    assert.ok(!emailsPara(op.email).some((e) => e.texto.includes('caiu-antes')));
  });
});
