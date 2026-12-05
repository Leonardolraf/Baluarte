-- W02: arquivo malicioso encontrado pelo agente osquery numa pasta de risco da estacao
-- (WorkstationThreat). Deteccao YARA (regras proprias do Baluarte) ou HASH (SHA-256 de arquivo
-- ja tido como malicioso). O agente so manda o que casou: caminho, SHA-256 e a regra. So aditiva.

-- CreateTable
CREATE TABLE "WorkstationThreat" (
    "id" TEXT NOT NULL,
    "workstationId" TEXT NOT NULL,
    "deteccao" TEXT NOT NULL,
    "caminho" TEXT NOT NULL,
    "sha256" TEXT,
    "regras" TEXT NOT NULL,
    "detectadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vistaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removidaEm" TIMESTAMP(3),

    CONSTRAINT "WorkstationThreat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkstationThreat_vistaEm_idx" ON "WorkstationThreat"("vistaEm");

-- CreateIndex
CREATE INDEX "WorkstationThreat_sha256_idx" ON "WorkstationThreat"("sha256");

-- CreateIndex
CREATE UNIQUE INDEX "WorkstationThreat_workstationId_deteccao_caminho_key" ON "WorkstationThreat"("workstationId", "deteccao", "caminho");

-- AddForeignKey
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_workstationId_fkey" FOREIGN KEY ("workstationId") REFERENCES "Workstation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Escrito a mao (o Prisma nao modela CHECK nem RLS). Os limites sao os do model
-- (DETECCOES_MALWARE, TAMANHO_MAXIMO_CAMINHO, TAMANHO_MAXIMO_REGRAS em models/agente.model.ts).
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_deteccao_check"
  CHECK ("deteccao" IN ('YARA', 'HASH'));
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_caminho_check"
  CHECK (char_length("caminho") BETWEEN 1 AND 1024);
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_sha256_check"
  CHECK ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_regras_check"
  CHECK (char_length("regras") BETWEEN 1 AND 512);
ALTER TABLE "WorkstationThreat" ADD CONSTRAINT "WorkstationThreat_datas_check"
  CHECK ("vistaEm" >= "detectadaEm");

-- RLS sem politicas: so o dono das tabelas (a API) le e escreve.
ALTER TABLE "WorkstationThreat" ENABLE ROW LEVEL SECURITY;

-- DT13: objeto novo nasce fechado para a API REST do Supabase (o RLS nao barra TRUNCATE).
-- Os papeis so existem no Supabase.
DO $$
DECLARE papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON "WorkstationThreat" FROM %I', papel);
    END IF;
  END LOOP;
END $$;
