-- B40: remove a coluna User.termosAceitosEm, da migration 20261014120000_termos_aceite (#5).
-- O #5 (termos de uso) foi fundido com o aviso de monitoramento (B18) em 19/10/2026: o gate
-- passou a ser a ciencia versionada (MonitoringAcknowledgement, userId + versao) e a coluna
-- ficou sem leitor nem escritor no codigo (git grep termosAceitosEm em backend/src,
-- baluarte-frontend e seeds = 0). Destrutiva: os instantes gravados se perdem. Na VM, dump
-- imediatamente antes do migrate deploy (DT18).

-- AlterTable
ALTER TABLE "User" DROP COLUMN "termosAceitosEm";
