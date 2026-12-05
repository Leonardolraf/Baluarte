-- W01: varredura web REAL (OWASP ZAP + Nuclei num worker), ao lado da simulada.
-- So aditiva: colunas novas no "Scan" (todas anulaveis, menos "modo", que nasce 'SIMULADO' em
-- toda linha existente) e a CHECK de status ganha 'FALHOU' (superconjunto da anterior: nenhuma
-- linha existente deixa de passar). Nenhuma tabela, sequence ou funcao nova, entao nao ha RLS
-- nem REVOKE a acrescentar (DT13): o "Scan" ja tem RLS desde 20261007195320_habilita_rls e as
-- permissoes de anon/authenticated ja foram revogadas em 20261010120000_revoga_permissoes_sobrando.

-- AlterTable
ALTER TABLE "Scan" ADD COLUMN     "atualizadoEm" TIMESTAMP(3),
ADD COLUMN     "erro" TEXT,
ADD COLUMN     "etapa" TEXT,
ADD COLUMN     "iniciadoEm" TIMESTAMP(3),
ADD COLUMN     "modo" TEXT NOT NULL DEFAULT 'SIMULADO',
ADD COLUMN     "progresso" INTEGER;

-- CreateIndex
CREATE INDEX "Scan_modo_status_idx" ON "Scan"("modo", "status");

-- CHECKs escritas a mao (o Prisma nao modela CHECK).
ALTER TABLE "Scan" DROP CONSTRAINT "Scan_status_check";
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_status_check" CHECK ("status" IN ('EM_FILA', 'EM_ANDAMENTO', 'CONCLUIDA', 'FALHOU'));
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_modo_check" CHECK ("modo" IN ('SIMULADO', 'REAL'));
-- FALHOU so existe no modo real: a simulada nao tem como falhar.
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_falhou_real_check" CHECK ("status" <> 'FALHOU' OR "modo" = 'REAL');
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_progresso_check" CHECK ("progresso" IS NULL OR ("progresso" BETWEEN 0 AND 100));
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_etapa_check" CHECK ("etapa" IS NULL OR length("etapa") BETWEEN 1 AND 200);
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_erro_check" CHECK ("erro" IS NULL OR (length("erro") BETWEEN 1 AND 1000 AND "status" = 'FALHOU'));
