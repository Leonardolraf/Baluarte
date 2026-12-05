#!/bin/sh
# Entrypoint da API no Docker.
#  - chave do JWT (RS256, W07): sem JWT_PRIVATE_KEY/JWT_PRIVATE_KEY_FILE, gera uma no volume
#    /data (jwt-private.pem) na primeira subida; nada de chave fixa na imagem;
#  - aplica as migrations no PostgreSQL (`migrate deploy`: só aplica o que falta, nunca apaga);
#  - seeds DESLIGADOS por omissão (DT28). Só rodam se pedidos explicitamente, e cada um só
#    na PRIMEIRA subida bem-sucedida com aquele volume /data (marcador próprio):
#      SEED_CONTRATO=1 -> `seed` (admin/analista/colaborador com as senhas públicas do README,
#                         ativos e departamentos do contrato da N2 AT1; Newman/Robot precisam dele);
#      SEED_DEMO=1     -> `seed:demo` (dados de demonstração; faz deleteMany e recria contas
#                         com senhas aleatórias novas, gravadas em $DATA_DIR/senhas-demo.txt,
#                         ao lado da chave do JWT: nada de senha fixa na imagem, DT32).
#  - SEMEAR_PROIBIDO=1 ou NODE_ENV=production com qualquer SEED_*=1: recusa subir (exit 1).
set -e

case "${DATABASE_URL:-}" in
  postgres://*|postgresql://*) ;;
  *) echo "[entrypoint] DATABASE_URL deve apontar para o PostgreSQL (postgresql://...)" >&2; exit 1 ;;
esac

SEED_CONTRATO="${SEED_CONTRATO:-0}"
SEED_DEMO="${SEED_DEMO:-0}"

# Trava dos seeds fora do ambiente local (DT28). O seed de contrato faz upsert por e-mail
# @empresa.com com `update: {}` e, no create, ids FIXOS (u-000, u-001, u-002; prisma/seed.ts):
#  - banco novo ou vazio: CRIA as contas com as senhas públicas do README (motivo do padrão 0);
#  - banco que já tem esses ids com outro e-mail (a produção, contas @baluarte.test de 07/10):
#    violação de chave primária, o seed lança, o set -e derruba o script e a API NÃO sobe.
# Nos dois casos, recusar aqui com mensagem clara é melhor que seguir.
# Não dá para travar pelo host do DATABASE_URL: na VM de produção o banco também é `db`
# (docker-compose.servidor.yml), igual ao compose local. Por isso a trava é explícita.
if [ "$SEED_CONTRATO" = "1" ] || [ "$SEED_DEMO" = "1" ]; then
  if [ "${SEMEAR_PROIBIDO:-0}" = "1" ] || [ "${NODE_ENV:-}" = "production" ]; then
    echo "[entrypoint] seed recusado: SEED_CONTRATO=$SEED_CONTRATO SEED_DEMO=$SEED_DEMO com SEMEAR_PROIBIDO=${SEMEAR_PROIBIDO:-0} NODE_ENV=${NODE_ENV:-}. O seed de contrato cria contas com as senhas públicas do README e o seed:demo apaga e recria dados; neste ambiente use SEED_CONTRATO=0 e SEED_DEMO=0" >&2
    exit 1
  fi
fi

# DATA_DIR sobrescrevível só para o teste do entrypoint (tests/unidade/entrypoint.test.ts).
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR"

# JWT RS256 (W07): a chave privada só existe no servidor. Sem JWT_PRIVATE_KEY nem
# JWT_PRIVATE_KEY_FILE no ambiente, usa a do volume ($DATA_DIR/jwt-private.pem), gerada na
# primeira subida (RSA 2048, só o dono lê). Tokens continuam válidos entre reinícios.
if [ -z "${JWT_PRIVATE_KEY:-}" ] && [ -z "${JWT_PRIVATE_KEY_FILE:-}" ]; then
  if [ ! -s "$DATA_DIR/jwt-private.pem" ]; then
    (
      umask 077
      node -e "process.stdout.write(require('crypto').generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}))" > "$DATA_DIR/jwt-private.pem.tmp"
      mv "$DATA_DIR/jwt-private.pem.tmp" "$DATA_DIR/jwt-private.pem"
    )
    chmod 600 "$DATA_DIR/jwt-private.pem"
    echo "[entrypoint] chave do JWT (RS256) gerada em $DATA_DIR/jwt-private.pem"
  fi
  JWT_PRIVATE_KEY_FILE="$DATA_DIR/jwt-private.pem"
  export JWT_PRIVATE_KEY_FILE
fi

# Transição do HS256: o jwt.secret que este entrypoint gerava antes do W07 só é lido (nunca
# mais gerado), e só serve se JWT_HS256_ACEITAR_ATE pedir a janela (ver token.service.ts).
if [ -z "${JWT_SECRET:-}" ] && [ -f "$DATA_DIR/jwt.secret" ]; then
  JWT_SECRET="$(cat "$DATA_DIR/jwt.secret")"
  export JWT_SECRET
fi

npx prisma migrate deploy

# Seed de contrato: só com SEED_CONTRATO=1 e só uma vez por volume. Se falhar, o set -e
# derruba a subida e o marcador não é criado (a próxima subida tenta de novo).
MARCADOR_CONTRATO="$DATA_DIR/.seed-contrato-ok"
if [ "$SEED_CONTRATO" = "1" ] && [ ! -f "$MARCADOR_CONTRATO" ]; then
  npm run --silent seed
  touch "$MARCADOR_CONTRATO"
fi

MARCADOR="$DATA_DIR/.seed-demo-ok"
if [ "$SEED_DEMO" = "1" ] && [ ! -f "$MARCADOR" ]; then
  # DT32: as senhas da demonstração vão para o volume, nunca para a imagem nem para o log.
  SENHAS_DEMO_ARQUIVO="$DATA_DIR/senhas-demo.txt" npm run --silent seed:demo && touch "$MARCADOR"
fi

exec npx tsx src/server.ts
