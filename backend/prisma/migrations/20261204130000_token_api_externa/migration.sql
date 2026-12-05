-- W03 (US-014, RF15): tokens de acesso da API REST externa (/api/v1) e o contador dos limites
-- dela. So aditiva. O token e um JWT com prefixo `blt_api_`, mostrado uma vez; aqui fica so o
-- HASH SHA-256 (como o node_key e o link de redefinicao) e os ultimos 8 caracteres, para
-- reconhecer o token na tela e na auditoria. criadoPorId/revogadoPorId sao id simples, SEM FK
-- (como o autor do AuditLog): a linha e um registro historico e sobrevive a exclusao da conta.

-- CreateTable
CREATE TABLE "ApiToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "finalToken" TEXT NOT NULL,
    "descricao" TEXT NOT NULL,
    "escopos" TEXT[],
    "criadoPorId" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "ultimoUsoEm" TIMESTAMP(3),
    "revogadoEm" TIMESTAMP(3),
    "revogadoPorId" TEXT,

    CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiTokenEvento" (
    "id" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiTokenEvento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_tokenHash_key" ON "ApiToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ApiToken_criadoEm_idx" ON "ApiToken"("criadoEm");

-- CreateIndex
CREATE INDEX "ApiTokenEvento_chave_criadoEm_idx" ON "ApiTokenEvento"("chave", "criadoEm");

-- CreateIndex
CREATE INDEX "ApiTokenEvento_criadoEm_idx" ON "ApiTokenEvento"("criadoEm");

-- Escrito a mao (o Prisma nao modela CHECK nem RLS).
-- Escopos: a lista ESCOPOS_API de models/tokenApi.model.ts (mudar la exige migration nova).
-- O Prisma cria String[] como TEXT[] anulavel; a CHECK exige a lista (nao vazia, so escopos
-- conhecidos) sem mudar a coluna, para o migrate diff nao ver divergencia.
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_escopos_check"
  CHECK ("escopos" IS NOT NULL AND cardinality("escopos") BETWEEN 1 AND 4
         AND "escopos" <@ ARRAY['vulnerabilidades', 'ativos', 'dashboard', 'campanhas']::text[]);
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_descricao_check"
  CHECK (char_length("descricao") BETWEEN 1 AND 100);
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_finalToken_check"
  CHECK (char_length("finalToken") = 8);
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_tokenHash_check"
  CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_expiraEm_check"
  CHECK ("expiraEm" > "criadoEm");
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_revogacao_check"
  CHECK (("revogadoEm" IS NULL) = ("revogadoPorId" IS NULL));
ALTER TABLE "ApiTokenEvento" ADD CONSTRAINT "ApiTokenEvento_chave_check"
  CHECK (char_length("chave") BETWEEN 1 AND 120);

-- RLS sem politicas: so o dono das tabelas (a API) le e escreve.
ALTER TABLE "ApiToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApiTokenEvento" ENABLE ROW LEVEL SECURITY;

-- DT13: objeto novo nasce fechado para a API REST do Supabase (o RLS nao barra TRUNCATE).
-- Os papeis so existem no Supabase.
DO $$
DECLARE papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON "ApiToken" FROM %I', papel);
      EXECUTE format('REVOKE ALL ON "ApiTokenEvento" FROM %I', papel);
    END IF;
  END LOOP;
END $$;
