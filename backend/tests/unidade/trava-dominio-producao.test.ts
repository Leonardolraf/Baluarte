// Testes de UNIDADE da blindagem de CAMPANHA_SEM_TRAVA_DOMINIO em producao (DT19/DT38): sem banco.
// O flag derruba a trava de dominio da campanha e aceita destinatario de qualquer dominio; vale so
// em teste local. Em producao a API recusa subir com ele ligado (falha rapido no boot, como a
// exigencia de DOMINIO_INTERNO do DT28 e a da chave do JWT do W07). Fora de producao nada muda.
// O ultimo bloco sobe o src/server.ts de verdade num processo filho (numa porta livre reservada na
// hora, sem banco) para conferir que a checagem esta ligada na subida.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { validarTravaDominio } from '../../src/models/dominio.model.js';

const salvo = { NODE_ENV: process.env.NODE_ENV, CAMPANHA_SEM_TRAVA_DOMINIO: process.env.CAMPANHA_SEM_TRAVA_DOMINIO };
afterEach(() => {
  for (const [k, v] of Object.entries(salvo)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('validarTravaDominio (DT19/DT38)', () => {
  it('produção com o flag ligado (=1): recusa, e a mensagem cita só o nome da variável', () => {
    process.env.NODE_ENV = 'production';
    process.env.CAMPANHA_SEM_TRAVA_DOMINIO = '1';
    assert.throws(() => validarTravaDominio(), /CAMPANHA_SEM_TRAVA_DOMINIO não pode ficar ligado em produção/);
  });

  it('produção com o flag desligado (ausente, vazio ou 0): sobe normal', () => {
    process.env.NODE_ENV = 'production';
    for (const v of [undefined, '', '0', 'false']) {
      if (v === undefined) delete process.env.CAMPANHA_SEM_TRAVA_DOMINIO;
      else process.env.CAMPANHA_SEM_TRAVA_DOMINIO = v;
      assert.doesNotThrow(() => validarTravaDominio(), JSON.stringify(v));
    }
  });

  it('fora de produção o flag continua permitido (dev, teste e sem NODE_ENV)', () => {
    process.env.CAMPANHA_SEM_TRAVA_DOMINIO = '1';
    for (const env of ['development', 'test']) {
      process.env.NODE_ENV = env;
      assert.doesNotThrow(() => validarTravaDominio(), env);
    }
    delete process.env.NODE_ENV;
    assert.doesNotThrow(() => validarTravaDominio());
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

// Sobe src/server.ts em producao com DOMINIO_INTERNO e chave RSA validos (para passar pelas outras
// checagens) e espera sair (recusa) ou anunciar que esta ouvindo (sobe). Chave de teste gerada na
// hora, nunca em disco.
const CHAVE_JWT = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

async function subirServidor(flag: string): Promise<{ subiu: boolean; codigo: number | null; saida: string }> {
  const porta = await portaLivre();
  return new Promise((ok) => {
    const filho = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: resolve(import.meta.dirname, '../..'),
      env: {
        ...process.env, NODE_ENV: 'production', PORT: String(porta),
        JWT_PRIVATE_KEY: CHAVE_JWT, JWT_PRIVATE_KEY_FILE: '', JWT_HS256_ACEITAR_ATE: '',
        JWT_CHAVES_PUBLICAS_ANTERIORES: '', DOMINIO_INTERNO: '@baluarte.test',
        CAMPANHA_SEM_TRAVA_DOMINIO: flag,
      },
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

describe('src/server.ts em produção: trava de domínio (DT19/DT38)', () => {
  it('com CAMPANHA_SEM_TRAVA_DOMINIO=1 o processo não sobe e o log cita a variável', async () => {
    const r = await subirServidor('1');
    assert.equal(r.subiu, false, r.saida);
    assert.notEqual(r.codigo, 0);
    assert.match(r.saida, /CAMPANHA_SEM_TRAVA_DOMINIO não pode ficar ligado em produção/);
  });

  it('com o flag desligado (0) o processo sobe normal', async () => {
    const r = await subirServidor('0');
    assert.equal(r.subiu, true, r.saida);
  });
});
