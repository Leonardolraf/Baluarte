// Testes de UNIDADE da exigencia de DOMINIO_INTERNO em producao (DT28): sem banco. O padrao
// @empresa.com e o do contrato N2 AT1 e tem dono real; em producao a API recusa subir sem um
// dominio valido e proprio. Fora de producao nada muda (padrao @empresa.com).
// O ultimo bloco sobe o src/server.ts de verdade num processo filho (numa porta livre reservada na
// hora, sem banco) para conferir que a checagem esta ligada na subida, como a do JWT_SECRET.
// PORT=0 nao serve: o src/server.ts faz `Number(PORT) || 8080` e o 0 cai na 8080, entao o teste
// falhava com EADDRINUSE sempre que outra API ocupava a 8080 (achado em 24/11/2026).
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { dominioInterno, destinatarioInterno, validarDominioInterno } from '../../src/models/dominio.model.js';

const salvo = { NODE_ENV: process.env.NODE_ENV, DOMINIO_INTERNO: process.env.DOMINIO_INTERNO };
afterEach(() => {
  for (const [k, v] of Object.entries(salvo)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('validarDominioInterno (DT28)', () => {
  it('produção sem a variável (ausente, vazia ou só espaços): recusa', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DOMINIO_INTERNO;
    assert.throws(() => validarDominioInterno(), /DOMINIO_INTERNO é obrigatório em produção/);
    for (const v of ['', '   ', ' , ; ']) {
      process.env.DOMINIO_INTERNO = v;
      assert.throws(() => validarDominioInterno(), /obrigatório/, JSON.stringify(v));
    }
  });

  it('produção com valor inválido (sozinho ou no meio de uma lista válida): recusa', () => {
    process.env.NODE_ENV = 'production';
    for (const v of ['baluarte', '@baluarte', '@@baluarte.test', '@baluarte..test', 'pessoa@gmail', 'pessoa@@gmail.com', '@baluarte.test,@typo', '@-x.com']) {
      process.env.DOMINIO_INTERNO = v;
      assert.throws(() => validarDominioInterno(), /DOMINIO_INTERNO inválido em produção/, v);
    }
  });

  it('produção com @empresa.com (sozinho, na lista, endereço ou subdomínio): recusa como domínio de terceiro', () => {
    process.env.NODE_ENV = 'production';
    for (const v of ['@empresa.com', 'EMPRESA.COM', '@baluarte.test,@empresa.com', 'fulano@empresa.com', '@rh.empresa.com']) {
      process.env.DOMINIO_INTERNO = v;
      assert.throws(() => validarDominioInterno(), /não pode usar @empresa\.com em produção.*terceiro/, v);
    }
  });

  it('produção com domínio válido: sobe e usa o valor da variável', () => {
    process.env.NODE_ENV = 'production';
    process.env.DOMINIO_INTERNO = '@baluarte.test, pessoa@gmail.com, minhaempresa.com.br';
    assert.doesNotThrow(() => validarDominioInterno());
    assert.equal(dominioInterno(), '@baluarte.test');
    assert.ok(destinatarioInterno('ana@baluarte.test'));
    assert.ok(destinatarioInterno('pessoa@gmail.com'));
    assert.ok(destinatarioInterno('rh@minhaempresa.com.br'));
    assert.equal(destinatarioInterno('ana@empresa.com'), false);
  });

  it('dev e teste sem a variável: não recusa e o padrão continua @empresa.com', () => {
    delete process.env.DOMINIO_INTERNO;
    for (const env of ['development', 'test']) {
      process.env.NODE_ENV = env;
      assert.doesNotThrow(() => validarDominioInterno());
      assert.equal(dominioInterno(), '@empresa.com');
      assert.ok(destinatarioInterno('colaborador@empresa.com'));
    }
    delete process.env.NODE_ENV;
    assert.doesNotThrow(() => validarDominioInterno());
  });
});

// Porta livre: o sistema escolhe uma (listen na 0), o teste le o numero e solta antes de subir o filho.
function portaLivre(): Promise<number> {
  return new Promise((ok, erro) => {
    const s = createServer();
    s.once('error', erro);
    s.listen(0, '127.0.0.1', () => {
      const endereco = s.address();
      const porta = typeof endereco === 'object' && endereco ? endereco.port : 0;
      s.close(() => ok(porta));
    });
  });
}

// Sobe src/server.ts e espera sair (recusa) ou anunciar que está ouvindo (sobe).
// W07: chave RSA de teste, gerada na hora (nunca em disco). Vazio nas variaveis = ausente.
const CHAVE_JWT = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

async function subirServidor(dominio: string, jwt: Record<string, string> = { JWT_PRIVATE_KEY: CHAVE_JWT }): Promise<{ subiu: boolean; codigo: number | null; saida: string }> {
  const porta = await portaLivre();
  return new Promise((ok) => {
    const filho = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: resolve(import.meta.dirname, '../..'),
      // DOMINIO_INTERNO vazio (não ausente): o dotenv não sobrescreve variável já definida,
      // então o backend/.env local não interfere.
      env: { ...process.env, NODE_ENV: 'production', PORT: String(porta), JWT_PRIVATE_KEY: '', JWT_PRIVATE_KEY_FILE: '', JWT_HS256_ACEITAR_ATE: '', JWT_CHAVES_PUBLICAS_ANTERIORES: '', ...jwt, DOMINIO_INTERNO: dominio },
    });
    let saida = '';
    const ler = (b: Buffer) => {
      saida += b.toString();
      if (saida.includes('ouvindo')) { filho.kill(); ok({ subiu: true, codigo: null, saida }); }
    };
    filho.stdout.on('data', ler);
    filho.stderr.on('data', ler);
    filho.on('exit', (codigo) => ok({ subiu: false, codigo, saida }));
  });
}

describe('src/server.ts em produção (DT28)', () => {
  it('sem DOMINIO_INTERNO o processo não sobe e o log explica o motivo', async () => {
    const r = await subirServidor('');
    assert.equal(r.subiu, false, r.saida);
    assert.notEqual(r.codigo, 0);
    assert.match(r.saida, /DOMINIO_INTERNO é obrigatório em produção/);
  });

  it('com @empresa.com o processo não sobe', async () => {
    const r = await subirServidor('@empresa.com');
    assert.equal(r.subiu, false, r.saida);
    assert.match(r.saida, /não pode usar @empresa\.com/);
  });

  it('com um domínio válido o processo sobe', async () => {
    const r = await subirServidor('@baluarte.test');
    assert.equal(r.subiu, true, r.saida);
  });
});

describe('src/server.ts em produção: chave do JWT (W07)', () => {
  it('sem chave RSA o processo não sobe e o log explica o motivo', async () => {
    const r = await subirServidor('@baluarte.test', {});
    assert.equal(r.subiu, false);
    assert.notEqual(r.codigo, 0);
    assert.match(r.saida, /JWT_PRIVATE_KEY .*obrigatória em produção/);
  });

  it('só com o JWT_SECRET antigo (HS256) também não sobe', async () => {
    const r = await subirServidor('@baluarte.test', { JWT_SECRET: 'segredo-antigo-bem-longo-de-producao' });
    assert.equal(r.subiu, false);
    assert.match(r.saida, /JWT_PRIVATE_KEY/);
  });

  it('com chave RSA válida sobe e anuncia RS256 com o kid', async () => {
    const r = await subirServidor('@baluarte.test');
    assert.equal(r.subiu, true, r.saida);
    assert.match(r.saida, /JWT RS256, kid [A-Za-z0-9_-]{43}/);
  });
});
