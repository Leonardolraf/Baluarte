-- W09: cancelar e repetir varredura web.
-- Status novo CANCELADA (a lista de STATUS_VARREDURA em src/models/dominio.model.ts) e o instante
-- do cancelamento. So aditiva: a CHECK fica mais larga (mantem o FALHOU do W01) e a coluna nova e
-- anulavel, entao o codigo anterior continua funcionando com o banco migrado. A tabela ja tem RLS
-- e os REVOKE da criacao; coluna nova herda os dois.

-- AlterTable
ALTER TABLE "Scan" ADD COLUMN "canceladoEm" TIMESTAMP(3);

ALTER TABLE "Scan" DROP CONSTRAINT "Scan_status_check";
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_status_check"
  CHECK ("status" IN ('EM_FILA', 'EM_ANDAMENTO', 'CONCLUIDA', 'FALHOU', 'CANCELADA'));

-- Cancelada tem o instante do cancelamento e nunca a data de conclusao; os outros status nao tem
-- instante de cancelamento.
ALTER TABLE "Scan" ADD CONSTRAINT "Scan_cancelamento_check"
  CHECK (
    ("status" = 'CANCELADA' AND "canceladoEm" IS NOT NULL AND "concluidoEm" IS NULL)
    OR ("status" <> 'CANCELADA' AND "canceladoEm" IS NULL)
  );
