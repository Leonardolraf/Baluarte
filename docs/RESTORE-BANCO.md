# Restore do banco a partir de um dump

Roteiro para recuperar o banco do Baluarte (PostgreSQL 17) a partir de um dump `pg_dump -Fc`, e para **provar** que um dump recupera o sistema antes de precisar dele. Escrito em 04/12/2026 (cartão DT18), depois do primeiro restore completo em banco limpo com API e login.

Backup sem restore conferido é esperança, não backup. A prova abaixo roda num Postgres descartável e não toca em produção.

## Regras

- **Dump tem dado pessoal real.** Nunca dentro do repositório, nunca em pasta sincronizada ou pública, nunca anexado a cartão, issue ou PR.
- **Em produção, só leitura** durante a prova: `pg_dump`, `ls` e `SELECT`. Restore em produção é operação destrutiva e só acontece com um dump novo tirado **imediatamente antes**.
- Postgres de prova sempre com porta publicada só em `127.0.0.1`, e apagado no fim (com o volume).
- Senhas da prova são geradas na hora e descartadas; nenhuma vai para arquivo versionado nem para o terminal.

## De onde vem o dump

| Origem | Onde fica | Frequência |
|---|---|---|
| Cópia fora da VM | PC do Leo, pasta de backups fora do repositório (`copia-semanal.ps1`) | Tentativa diária; copia quando a última boa tem mais de 6 dias. Falha gera notificação do Windows e, depois de 8 dias sem cópia boa, um aviso na Área de Trabalho |
| Backup diário | Host da VM, puxado às 03:00, retenção de 14 | Diária |
| Dumps manuais | `~/backups` na VM (`pre-<operação>-<data>-<sha>.dump`) | Antes de cada operação destrutiva |

Para um dump novo, na hora (só leitura no banco):

```bash
ssh baluarte-vm "docker exec baluarte-db-1 pg_dump -Fc -U baluarte -d baluarte > /tmp/baluarte.dump && sha256sum /tmp/baluarte.dump"
scp baluarte-vm:/tmp/baluarte.dump <pasta-fora-do-repo>/
ssh baluarte-vm "rm -f /tmp/baluarte.dump"
```

Confira o `sha256` local contra o da VM e que o arquivo começa com `PGDMP`.

## 1. Postgres 17 descartável

A versão do servidor de destino tem de ser **17**, a mesma do `pg_dump` que gerou o arquivo.

```bash
docker run -d --name restore-prova -p 127.0.0.1:55432:5432 \
  -e POSTGRES_USER=baluarte -e POSTGRES_PASSWORD="<gerada na hora>" -e POSTGRES_DB=postgres \
  postgres:17-alpine
docker cp <dump> restore-prova:/tmp/prova.dump
```

O papel se chama `baluarte` de propósito: é o dono dos objetos no dump, e assim o restore preserva dono e permissões sem `--no-owner`.

## 2. Restore

```bash
docker exec restore-prova sh -c '
set -e
psql -U baluarte -d postgres -c "CREATE DATABASE baluarte"
psql -U baluarte -d baluarte -c "CREATE EXTENSION IF NOT EXISTS citext"
pg_restore -l /tmp/prova.dump | grep -v -E "SCHEMA - public|rls_auto_enable" > /tmp/prova.lista
pg_restore -U baluarte -d baluarte -L /tmp/prova.lista --exit-on-error --single-transaction /tmp/prova.dump
'
```

Por que cada detalhe:

- **`citext` antes.** As colunas de e-mail são `citext`; criar a extensão primeiro evita depender da ordem do dump.
- **Pular `SCHEMA - public`.** Dumps vindos do Supabase trazem a criação do schema `public`, que já existe no banco novo e derruba o restore. Dumps da VM não trazem a linha; o filtro não faz mal.
- **Pular `rls_auto_enable`.** Função herdada do Supabase, que não faz parte do sistema e depende de objetos que só existem lá.
- **`--exit-on-error --single-transaction`.** Qualquer erro aborta tudo e nada fica pela metade. Código de saída 0 é o primeiro critério da prova.

## 3. Conferências no banco

**Contagem de todas as tabelas**, a mesma consulta no banco restaurado e em produção (em produção, numa transação só de leitura):

```sql
SET default_transaction_read_only = on;  -- só em produção
SELECT table_name || '|' ||
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY 1;
```

Critério: **zero divergência** em todas as tabelas. Se produção recebeu escrita entre o dump e a contagem, a diferença tem de ser explicável por essa escrita.

**Cadeia de auditoria** recalculada com a mesma função do trigger:

```sql
WITH c AS (
  SELECT sequencia, hash, "hashAnterior",
         lag(hash) OVER (ORDER BY sequencia) AS anterior,
         auditoria_calcular_hash("hashAnterior", id, "usuarioId", acao, detalhe, "timestamp") AS calculado
  FROM "AuditLog")
SELECT count(*) AS registros,
       count(*) FILTER (WHERE hash IS DISTINCT FROM calculado) AS hash_quebrado,
       count(*) FILTER (WHERE anterior IS NOT NULL AND "hashAnterior" IS DISTINCT FROM anterior) AS elo_quebrado
FROM c;
```

Critério: `hash_quebrado = 0` e `elo_quebrado = 0`.

**Trava e estrutura:**

```sql
SELECT tgname FROM pg_trigger WHERE tgrelid = '"AuditLog"'::regclass AND NOT tgisinternal;
-- esperado: AuditLog_encadear, AuditLog_somente_insercao, AuditLog_sem_truncate
SELECT count(*) FILTER (WHERE finished_at IS NULL) AS migrations_com_falha, count(*) FROM _prisma_migrations;
SELECT count(*) FILTER (WHERE relrowsecurity), count(*) FROM pg_class
WHERE relnamespace = 'public'::regnamespace AND relkind = 'r';  -- RLS em todas
```

E a trava de fato recusa (no banco de prova, nunca em produção): `DELETE FROM "AuditLog" WHERE sequencia = 1` e `TRUNCATE "AuditLog"` têm de falhar com "AuditLog e somente insercao".

## 4. API contra o banco restaurado

Sem rodar o seed. As senhas reais não são conhecidas de quem faz a prova, então o acesso é por um administrador temporário criado **só no banco de prova**: e-mail num domínio `.invalid`, senha aleatória gerada na hora, hash com o `bcryptjs` do próprio backend.

```bash
cd backend
DATABASE_URL="postgresql://baluarte:<senha>@127.0.0.1:55432/baluarte" \
DIRECT_URL="$DATABASE_URL" JWT_SECRET="<aleatório>" PORT=8097 \
SMTP_HOST=127.0.0.1 SMTP_PORT=1 CLAMAV_HOST=127.0.0.1 CLAMAV_PORT=1 \
VIRUSTOTAL_API_KEY= NVD_API_KEY= SUPABASE_URL= \
npx tsx src/server.ts
```

As variáveis vazias ou apontadas para `127.0.0.1:1` garantem que a prova não manda e-mail nem consulta serviço externo, mesmo com um `.env` local preenchido.

Roteiro mínimo (prefixo `/api`, respostas no envelope `dados`):

1. `POST /api/login` → 200 com token.
2. `GET /api/monitoramento/aviso` e `POST /api/monitoramento/ciencia` com a versão → 201. É uma **escrita**: prova que o trigger de INSERT encadeia em cima da cadeia restaurada.
3. `GET /api/auditoria/integridade` → 200, `integra: true`, `travaNoBanco: true`.
4. `GET /api/usuarios` → 200, com o total de produção mais o administrador temporário.

## 5. Desmontar

```bash
# parar a API (o tsx deixa um processo filho: confirme que a porta 8097 parou de responder)
docker rm -f -v restore-prova
```

Apagar também a lista do `pg_restore`, as senhas geradas e qualquer saída com contagens que tenha sido salva fora da pasta de backups.

## Restore de verdade (produção)

Mesma sequência, com três diferenças:

1. **Dump imediatamente antes**, mesmo que o banco esteja "quebrado": é ele que permite voltar atrás do restore.
2. A API parada durante o restore (`docker compose stop backend`), para não haver escrita no meio.
3. Depois do restore, as conferências da seção 3 contra os números do dump (`pg_restore -l` e as contagens do banco de prova), e o roteiro da seção 4 com uma conta real, feito pelo dono da conta.

## Registro da primeira prova (04/12/2026)

Dump da cópia fora da VM, tirado na hora (485 KB). `pg_restore` com código 0. 24 tabelas e 10.815 linhas, zero divergência contra produção. Auditoria com 349 registros, 0 hash quebrado e 0 elo quebrado. Os três triggers presentes, DELETE e TRUNCATE recusados. 21 migrations sem falha, RLS em 24 de 24 tabelas. API: login 200, ciência 201, integridade 200 (`integra: true`, 352 registros após as escritas da prova, `travaNoBanco: true`), 214 usuários (213 + o temporário). Contêiner e volume apagados no fim.
