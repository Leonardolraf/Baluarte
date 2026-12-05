// Testes de UNIDADE do entrypoint do Docker (DT28), sem Docker nem banco: roda o
// docker-entrypoint.sh de verdade no `sh`, com `npx` e `npm` falsos no PATH (só registram a
// chamada num arquivo) e um diretório temporário no lugar do /data (DATA_DIR).
// Confere: seeds desligados por omissão, marcador de cada seed, recusa com SEMEAR_PROIBIDO=1
// ou NODE_ENV=production e a recusa antiga de DATABASE_URL que não é PostgreSQL.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ENTRYPOINT = resolve(import.meta.dirname, '../../docker-entrypoint.sh');
const DATABASE_URL = 'postgresql://baluarte:x@db:5432/baluarte?schema=public';

// No Windows o `sh` é o do Git; em Linux/macOS, o do sistema.
function acharSh(): string | null {
  const candidatos = process.platform === 'win32'
    ? ['C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe', 'sh']
    : ['sh'];
  for (const c of candidatos) {
    const r = spawnSync(c, ['-c', 'exit 0']);
    if (!r.error && r.status === 0) return c;
  }
  return null;
}
const SH = acharSh();

// Caminho com barras normais: o sh do Git aceita `C:/...`, não `C:\...` em todo lugar.
const barra = (p: string) => p.replace(/\\/g, '/');

let raiz = '';
let stubs = '';
let contador = 0;

before(() => {
  raiz = mkdtempSync(join(tmpdir(), 'entrypoint-'));
  stubs = join(raiz, 'bin');
  mkdirSync(stubs);
  // `npx`/`npm` falsos: registram a linha de comando; `npm` falha se FALHAR_NPM=1.
  // Com REGISTRO_JWT, o `npx` falso registra as variáveis do JWT que a API receberia (W07).
  writeFileSync(
    join(stubs, 'npx'),
    '#!/bin/sh\necho "npx $*" >> "$REGISTRO"\n' +
      'if [ -n "${REGISTRO_JWT:-}" ] && [ "$1" = "tsx" ]; then echo "FILE=${JWT_PRIVATE_KEY_FILE:-} SECRET=${JWT_SECRET:-}" >> "$REGISTRO_JWT"; fi\n',
    { mode: 0o755 },
  );
  // Com REGISTRO_AMBIENTE, o `npm` falso também registra o SENHAS_DEMO_ARQUIVO que recebeu (DT32).
  writeFileSync(
    join(stubs, 'npm'),
    '#!/bin/sh\necho "npm $*" >> "$REGISTRO"\n' +
      'if [ -n "${REGISTRO_AMBIENTE:-}" ]; then echo "$* SENHAS_DEMO_ARQUIVO=${SENHAS_DEMO_ARQUIVO:-}" >> "$REGISTRO_AMBIENTE"; fi\n' +
      '[ "${FALHAR_NPM:-0}" = "1" ] && exit 7\nexit 0\n',
    { mode: 0o755 },
  );
});
after(() => { if (raiz) rmSync(raiz, { recursive: true, force: true }); });

function novoData(): string {
  const d = join(raiz, `data-${++contador}`);
  mkdirSync(d);
  return d;
}

interface Subida { status: number | null; chamadas: string[]; stderr: string }

function subir(dataDir: string, extra: Record<string, string> = {}): Subida {
  const registro = join(raiz, `registro-${++contador}.txt`);
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ['SEED_CONTRATO', 'SEED_DEMO', 'SEMEAR_PROIBIDO', 'NODE_ENV', 'JWT_SECRET', 'JWT_PRIVATE_KEY', 'JWT_PRIVATE_KEY_FILE', 'FALHAR_NPM']) delete env[k];
  Object.assign(env, {
    DATABASE_URL,
    DATA_DIR: barra(dataDir),
    REGISTRO: barra(registro),
    STUBS: barra(stubs),
    ENTRYPOINT: barra(ENTRYPOINT),
    ...extra,
  });
  // O PATH vai montado dentro do sh (no Windows o PATH do Node usa `;` e `C:`).
  const r = spawnSync(SH!, ['-c', 'PATH="$(cd "$STUBS" && pwd):$PATH"; export PATH; exec sh "$ENTRYPOINT"'], { env, encoding: 'utf8' });
  const chamadas = existsSync(registro) ? readFileSync(registro, 'utf8').split('\n').filter(Boolean) : [];
  return { status: r.status, chamadas, stderr: r.stderr };
}

const seeds = (s: Subida) => s.chamadas.filter((c) => c.startsWith('npm '));

describe('docker-entrypoint.sh: seeds (DT28)', { skip: SH ? false : 'sh não encontrado nesta máquina' }, () => {
  it('sem variáveis, nenhum seed roda: só migrations e a API', () => {
    const s = subir(novoData());
    assert.equal(s.status, 0, s.stderr);
    assert.deepEqual(s.chamadas, ['npx prisma migrate deploy', 'npx tsx src/server.ts']);
  });

  it('SEED_CONTRATO=1 roda o seed uma vez; na segunda subida o marcador impede', () => {
    const data = novoData();
    const primeira = subir(data, { SEED_CONTRATO: '1' });
    assert.equal(primeira.status, 0, primeira.stderr);
    assert.deepEqual(seeds(primeira), ['npm run --silent seed']);
    assert.ok(existsSync(join(data, '.seed-contrato-ok')));
    assert.ok(!existsSync(join(data, '.seed-demo-ok')), 'SEED_DEMO continua desligado');

    const segunda = subir(data, { SEED_CONTRATO: '1' });
    assert.equal(segunda.status, 0, segunda.stderr);
    assert.deepEqual(seeds(segunda), []);
    assert.ok(segunda.chamadas.includes('npx tsx src/server.ts'));
  });

  it('SEED_DEMO=1 também tem marcador próprio', () => {
    const data = novoData();
    assert.deepEqual(seeds(subir(data, { SEED_DEMO: '1' })), ['npm run --silent seed:demo']);
    assert.deepEqual(seeds(subir(data, { SEED_DEMO: '1' })), []);
  });

  it('SEED_DEMO=1 grava as senhas da demonstração no volume, ao lado da chave do JWT (DT32)', () => {
    const data = novoData();
    const ambiente = join(raiz, `ambiente-${++contador}.txt`);
    const s = subir(data, { SEED_CONTRATO: '1', SEED_DEMO: '1', REGISTRO_AMBIENTE: barra(ambiente), SENHAS_DEMO_ARQUIVO: '/app/senhas.txt' });
    assert.equal(s.status, 0, s.stderr);
    const linhas = readFileSync(ambiente, 'utf8').split('\n').filter(Boolean);
    // Só o seed:demo recebe o caminho do volume, e um valor herdado do ambiente não vale para ele.
    assert.deepEqual(linhas, [
      'run --silent seed SENHAS_DEMO_ARQUIVO=/app/senhas.txt',
      `run --silent seed:demo SENHAS_DEMO_ARQUIVO=${barra(data)}/senhas-demo.txt`,
    ]);
    assert.ok(existsSync(join(data, 'jwt-private.pem')), 'a chave do JWT fica na mesma pasta');
  });

  it('seed de contrato que falha derruba a subida e não grava o marcador', () => {
    const data = novoData();
    const s = subir(data, { SEED_CONTRATO: '1', FALHAR_NPM: '1' });
    assert.notEqual(s.status, 0);
    assert.ok(!existsSync(join(data, '.seed-contrato-ok')));
    assert.ok(!s.chamadas.includes('npx tsx src/server.ts'), 'a API não sobe');
  });

  it('SEMEAR_PROIBIDO=1 com SEED_CONTRATO=1 recusa antes de tocar no banco', () => {
    const s = subir(novoData(), { SEMEAR_PROIBIDO: '1', SEED_CONTRATO: '1' });
    assert.notEqual(s.status, 0);
    assert.match(s.stderr, /seed recusado/);
    assert.deepEqual(s.chamadas, [], 'nem migration, nem seed, nem API');
  });

  it('NODE_ENV=production com SEED_DEMO=1 recusa', () => {
    const s = subir(novoData(), { NODE_ENV: 'production', SEED_DEMO: '1' });
    assert.notEqual(s.status, 0);
    assert.match(s.stderr, /seed recusado/);
    assert.deepEqual(s.chamadas, []);
  });

  it('SEMEAR_PROIBIDO=1 sem seed pedido sobe normalmente (caso da VM)', () => {
    const s = subir(novoData(), { SEMEAR_PROIBIDO: '1', SEED_CONTRATO: '0', SEED_DEMO: '0', NODE_ENV: 'production' });
    assert.equal(s.status, 0, s.stderr);
    assert.deepEqual(s.chamadas, ['npx prisma migrate deploy', 'npx tsx src/server.ts']);
  });

  it('DATABASE_URL que não é PostgreSQL continua recusado', () => {
    const s = subir(novoData(), { DATABASE_URL: 'file:./dev.db' });
    assert.notEqual(s.status, 0);
    assert.match(s.stderr, /DATABASE_URL deve apontar para o PostgreSQL/);
    assert.deepEqual(s.chamadas, []);
  });
});

describe('docker-entrypoint.sh: chave do JWT RS256 (W07)', { skip: SH ? false : 'sh não encontrado nesta máquina' }, () => {
  function subirComJwt(data: string, extra: Record<string, string> = {}): { s: Subida; jwt: string } {
    const registroJwt = join(raiz, `jwt-${++contador}.txt`);
    const s = subir(data, { REGISTRO_JWT: barra(registroJwt), ...extra });
    return { s, jwt: existsSync(registroJwt) ? readFileSync(registroJwt, 'utf8').trim() : '' };
  }

  it('sem chave no ambiente, gera uma RSA de 2048 bits no volume e a reaproveita na próxima subida', () => {
    const data = novoData();
    const primeira = subirComJwt(data);
    assert.equal(primeira.s.status, 0, primeira.s.stderr);
    const arquivo = join(data, 'jwt-private.pem');
    const pem = readFileSync(arquivo, 'utf8');
    const chave = createPrivateKey(pem);
    assert.equal(chave.asymmetricKeyType, 'rsa');
    assert.equal(chave.asymmetricKeyDetails?.modulusLength, 2048);
    assert.equal(primeira.jwt, `FILE=${barra(data)}/jwt-private.pem SECRET=`);
    assert.ok(!existsSync(join(data, 'jwt.secret')), 'não gera mais o segredo HS256');
    if (process.platform !== 'win32') assert.equal(statSync(arquivo).mode & 0o777, 0o600);

    const segunda = subirComJwt(data);
    assert.equal(segunda.s.status, 0, segunda.s.stderr);
    assert.equal(readFileSync(arquivo, 'utf8'), pem, 'a mesma chave: as sessões sobrevivem ao reinício');
  });

  it('com JWT_PRIVATE_KEY ou JWT_PRIVATE_KEY_FILE no ambiente, não gera nada no volume', () => {
    for (const extra of [{ JWT_PRIVATE_KEY: 'chave-do-ambiente' }, { JWT_PRIVATE_KEY_FILE: '/run/secrets/jwt.pem' }] as Record<string, string>[]) {
      const data = novoData();
      const { s, jwt } = subirComJwt(data, extra);
      assert.equal(s.status, 0, s.stderr);
      assert.ok(!existsSync(join(data, 'jwt-private.pem')));
      assert.equal(jwt, `FILE=${extra.JWT_PRIVATE_KEY_FILE ?? ''} SECRET=`);
    }
  });

  it('um jwt.secret antigo do volume é repassado (só para a transição), sem sobrescrever o do ambiente', () => {
    const data = novoData();
    writeFileSync(join(data, 'jwt.secret'), 'segredo-antigo-do-volume');
    assert.match(subirComJwt(data).jwt, / SECRET=segredo-antigo-do-volume$/);
    assert.match(subirComJwt(data, { JWT_SECRET: 'do-ambiente' }).jwt, / SECRET=do-ambiente$/);
  });
});
