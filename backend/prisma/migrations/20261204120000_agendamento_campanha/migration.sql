-- W05: agendamento e disparo automatico de campanhas. So aditiva: campanha antiga fica com
-- "agendadaPara" nulo (saiu na criacao) e "envioConfirmado" falso, e nada muda para ela.
--
-- "disparadaEm" e a reivindicacao do disparo: o disparador grava a coluna com a linha travada
-- (FOR UPDATE SKIP LOCKED) e so quem gravou envia, entao dois disparadores ao mesmo tempo nao
-- mandam duas vezes. O instante vem de clock_timestamp() lido depois da trava (DT10).

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "agendadaPara" TIMESTAMP(3),
ADD COLUMN     "canceladaEm" TIMESTAMP(3),
ADD COLUMN     "disparadaEm" TIMESTAMP(3),
ADD COLUMN     "envioConfirmado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "motivoCancelamento" TEXT;

-- CreateIndex
CREATE INDEX "Campaign_agendadaPara_idx" ON "Campaign"("agendadaPara");

-- Escrito a mao (o Prisma nao modela CHECK).
-- So campanha agendada e disparada pelo disparador automatico.
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_disparadaEm_check"
  CHECK ("disparadaEm" IS NULL OR "agendadaPara" IS NOT NULL);
-- Cancelamento sempre com motivo, e motivo so com cancelamento.
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_cancelamento_check"
  CHECK (("canceladaEm" IS NULL) = ("motivoCancelamento" IS NULL));
-- So campanha agendada e cancelada (a imediata ja saiu na criacao).
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_canceladaEm_check"
  CHECK ("canceladaEm" IS NULL OR "agendadaPara" IS NOT NULL);
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_motivoCancelamento_check"
  CHECK ("motivoCancelamento" IS NULL OR "motivoCancelamento" IN ('MANUAL', 'SEM_DESTINATARIOS_ELEGIVEIS', 'CONFIRMACAO_ENVIO_EM_MASSA'));

-- Sem tabela nem funcao nova: a RLS do "Campaign" (20261007195320_habilita_rls) e os grants
-- revogados valem para as colunas novas; nenhum REVOKE a acrescentar.
