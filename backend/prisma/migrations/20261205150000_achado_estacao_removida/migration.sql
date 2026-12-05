-- DT37: achado de estacao removida. So aditiva; nao apaga nenhuma linha.
--
-- Antes: Finding.workstationId e FK ON DELETE SET NULL. Quando uma estacao era apagada (o que a
-- API nunca faz: so por SQL, direto no banco), o inventario dela caia em cascata e os achados
-- ficavam com workstationId NULL, sem nada que dissesse de qual maquina vieram. Sumiam das visoes
-- por estacao e continuavam nas contagens globais (17 na producao em 20/10/2026).
--
-- Agora:
-- 1. Tres colunas guardam a estacao de onde o achado veio: nome e host do ativo dela e o instante
--    da remocao. Sao preenchidas pelo trigger abaixo, no momento da exclusao.
-- 2. O trigger BEFORE DELETE em "Workstation" recusa a exclusao enquanto a estacao tiver achado em
--    aberto (fora de 'Resolvida' e 'Risco aceito', a lista STATUS_FINDING_ENCERRADO): sumir com a
--    maquina nao corrige a vulnerabilidade, e o achado aberto de uma estacao que nao existe mais
--    so infla o risco sem dono (nunca apagar em silencio, como no PR #36). Sem achado aberto, ele
--    carimba os achados com nome, host e instante e solta o vinculo (workstationId NULL) na mesma
--    instrucao; o SET NULL da FK fica sem o que fazer, mas continua como rede.
-- 3. Backfill dos orfaos que ja existem: nome e host vem do ativo da varredura que gerou o achado
--    (a "verificacao do inventario" roda no ativo da estacao, e o ativo nao sai com varredura:
--    Scan -> Asset e RESTRICT). O instante da remocao fica NULL: ninguem registrou quando foi.

-- AlterTable
ALTER TABLE "Finding" ADD COLUMN "estacaoRemovidaEm" TIMESTAMP(3),
ADD COLUMN "estacaoRemovidaHost" TEXT,
ADD COLUMN "estacaoRemovidaNome" TEXT;

-- CHECK (a mao): so achado sem estacao carrega a estacao removida; o instante e o host so com o nome.
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_estacaoRemovida_check" CHECK (
  ("estacaoRemovidaNome" IS NULL OR "workstationId" IS NULL)
  AND ("estacaoRemovidaNome" IS NULL OR length("estacaoRemovidaNome") BETWEEN 1 AND 255)
  AND ("estacaoRemovidaHost" IS NULL OR ("estacaoRemovidaNome" IS NOT NULL AND length("estacaoRemovidaHost") BETWEEN 1 AND 255))
  AND ("estacaoRemovidaEm" IS NULL OR "estacaoRemovidaNome" IS NOT NULL)
);

-- Backfill dos orfaos ja existentes (achado de estacao = tem base de vulnerabilidade, B14).
UPDATE "Finding" AS f
   SET "estacaoRemovidaNome" = a."nome", "estacaoRemovidaHost" = a."host"
  FROM "Scan" s JOIN "Asset" a ON a."id" = s."assetId"
 WHERE f."scanId" = s."id" AND f."workstationId" IS NULL AND f."baseVulnerabilidade" IS NOT NULL;

-- Trigger da exclusao da estacao.
CREATE FUNCTION estacao_antes_de_remover() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  abertos integer;
  v_nome text;
  v_host text;
BEGIN
  -- Trava a estacao e os achados dela antes de contar: um cruzamento simultaneo (que insere achado
  -- com FK para a estacao) ou uma mudanca de status em paralelo espera esta transacao terminar.
  PERFORM 1 FROM "Workstation" WHERE "id" = OLD."id" FOR UPDATE;
  PERFORM 1 FROM "Finding" WHERE "workstationId" = OLD."id" FOR UPDATE;
  SELECT count(*) INTO abertos FROM "Finding"
   WHERE "workstationId" = OLD."id" AND "status" NOT IN ('Resolvida', 'Risco aceito');
  IF abertos > 0 THEN
    RAISE EXCEPTION 'Estacao % tem % achado(s) em aberto: exclusao recusada', OLD."id", abertos
      USING ERRCODE = 'restrict_violation',
            HINT = 'Resolva os achados ou marque risco aceito antes de remover a estacao (DT37).';
  END IF;
  SELECT a."nome", a."host" INTO v_nome, v_host FROM "Asset" a WHERE a."id" = OLD."assetId";
  UPDATE "Finding"
     SET "workstationId" = NULL,
         "estacaoRemovidaNome" = v_nome,
         "estacaoRemovidaHost" = v_host,
         "estacaoRemovidaEm" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
   WHERE "workstationId" = OLD."id";
  RETURN OLD;
END $$;

CREATE TRIGGER "Workstation_antes_de_remover"
BEFORE DELETE ON "Workstation"
FOR EACH ROW EXECUTE FUNCTION estacao_antes_de_remover();

-- DT13: funcao nova nasce fechada para a API REST do Supabase (PUBLIC, anon, authenticated).
-- O trigger roda como o dono da tabela; ninguem precisa chamar a funcao direto.
DO $$
DECLARE papel text;
BEGIN
  REVOKE ALL ON FUNCTION estacao_antes_de_remover() FROM PUBLIC;
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION estacao_antes_de_remover() FROM %I', papel);
    END IF;
  END LOOP;
END $$;
