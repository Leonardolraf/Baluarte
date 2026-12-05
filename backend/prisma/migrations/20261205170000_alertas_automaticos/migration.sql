-- W04 (US-013): alertas automaticos por e-mail. Regras de alerta do usuario e os disparos de
-- cada regra (dedup por regra + chave do evento, fila de envio agrupado e o "lido" do sino).
-- So aditiva: duas tabelas novas, nada muda nas existentes.

-- CreateTable
CREATE TABLE "AlertRule" (
    "id" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipoEvento" TEXT NOT NULL,
    "limiar" DOUBLE PRECISION,
    "canal" TEXT NOT NULL DEFAULT 'EMAIL',
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AlertRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertFiring" (
    "id" TEXT NOT NULL,
    "regraId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "envio" TEXT NOT NULL DEFAULT 'PENDENTE',
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "tentadoEm" TIMESTAMP(3),
    "enviadoEm" TIMESTAMP(3),
    "lidoEm" TIMESTAMP(3),

    CONSTRAINT "AlertFiring_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AlertRule_usuarioId_idx" ON "AlertRule"("usuarioId");

-- CreateIndex
CREATE INDEX "AlertRule_tipoEvento_ativo_idx" ON "AlertRule"("tipoEvento", "ativo");

-- CreateIndex
CREATE INDEX "AlertFiring_envio_regraId_idx" ON "AlertFiring"("envio", "regraId");

-- CreateIndex
CREATE INDEX "AlertFiring_regraId_criadoEm_idx" ON "AlertFiring"("regraId", "criadoEm");

-- CreateIndex
CREATE UNIQUE INDEX "AlertFiring_regraId_chave_key" ON "AlertFiring"("regraId", "chave");

-- AddForeignKey
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_regraId_fkey" FOREIGN KEY ("regraId") REFERENCES "AlertRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Escrito a mao (o Prisma nao modela CHECK nem RLS). As listas espelham src/models/alerta.model.ts.
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_nome_check"
  CHECK (char_length("nome") BETWEEN 1 AND 80);
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_tipoEvento_check"
  CHECK ("tipoEvento" IN ('CVSS_MINIMO', 'TAXA_CLIQUE', 'ARQUIVO_MALICIOSO', 'ESTACAO_OFFLINE'));
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_canal_check"
  CHECK ("canal" IN ('EMAIL'));
-- Limiar por tipo: nota CVSS de 0,1 a 10; taxa de clique de 1 a 100 (%); nulo nos tipos sem limiar.
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_limiar_check"
  CHECK (
    ("tipoEvento" = 'CVSS_MINIMO' AND "limiar" BETWEEN 0.1 AND 10)
    OR ("tipoEvento" = 'TAXA_CLIQUE' AND "limiar" BETWEEN 1 AND 100)
    OR ("tipoEvento" IN ('ARQUIVO_MALICIOSO', 'ESTACAO_OFFLINE') AND "limiar" IS NULL)
  );

ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_chave_check"
  CHECK (char_length("chave") BETWEEN 1 AND 200);
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_titulo_check"
  CHECK (char_length("titulo") BETWEEN 1 AND 300);
-- O link e sempre um caminho do frontend (o e-mail monta a URL com FRONTEND_URL), nunca uma URL de fora.
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_link_check"
  CHECK ("link" ~ '^/[A-Za-z0-9/_-]*$' AND char_length("link") <= 200);
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_envio_check"
  CHECK ("envio" IN ('PENDENTE', 'ENVIADO', 'FALHOU', 'DISPENSADO'));
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_tentativas_check"
  CHECK ("tentativas" BETWEEN 0 AND 3);
-- Enviado tem data de envio; pendente que nunca foi tentado nao tem tentativa.
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_enviado_check"
  CHECK (("envio" = 'ENVIADO') = ("enviadoEm" IS NOT NULL));
ALTER TABLE "AlertFiring" ADD CONSTRAINT "AlertFiring_tentado_check"
  CHECK (("tentativas" = 0) = ("tentadoEm" IS NULL));

-- RLS sem politicas: so o dono das tabelas (a API) le e escreve.
ALTER TABLE "AlertRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AlertFiring" ENABLE ROW LEVEL SECURITY;

-- DT13: objeto novo nasce fechado para a API REST do Supabase. O RLS nao barra TRUNCATE.
-- Os papeis so existem no Supabase.
DO $$
DECLARE papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON "AlertRule" FROM %I', papel);
      EXECUTE format('REVOKE ALL ON "AlertFiring" FROM %I', papel);
    END IF;
  END LOOP;
END $$;
