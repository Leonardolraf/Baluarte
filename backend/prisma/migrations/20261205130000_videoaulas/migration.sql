-- #12: plataforma publica de videoaulas. So aditiva: tabelas novas (Aula, AulaProgresso,
-- CadastroAlunoPedido), o perfil 'Aluno' na CHECK de User.perfil (lista PERFIS_BANCO de
-- src/models/dominio.model.ts) e quatro aulas de exemplo. A aula guarda so a URL do video
-- (YouTube/Vimeo embed ou arquivo estatico por HTTPS): nao existe upload de video pela API.

-- CreateTable
CREATE TABLE "Aula" (
    "id" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "descricao" TEXT NOT NULL,
    "videoUrl" TEXT NOT NULL,
    "fonte" TEXT,
    "ordem" INTEGER NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Aula_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AulaProgresso" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "aulaId" TEXT NOT NULL,
    "concluidaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AulaProgresso_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CadastroAlunoPedido" (
    "id" TEXT NOT NULL,
    "email" CITEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CadastroAlunoPedido_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Aula_ordem_idx" ON "Aula"("ordem");

-- CreateIndex
CREATE INDEX "AulaProgresso_aulaId_idx" ON "AulaProgresso"("aulaId");

-- CreateIndex
CREATE UNIQUE INDEX "AulaProgresso_userId_aulaId_key" ON "AulaProgresso"("userId", "aulaId");

-- CreateIndex
CREATE INDEX "CadastroAlunoPedido_criadoEm_idx" ON "CadastroAlunoPedido"("criadoEm");

-- CreateIndex
CREATE INDEX "CadastroAlunoPedido_email_criadoEm_idx" ON "CadastroAlunoPedido"("email", "criadoEm");

-- AddForeignKey
ALTER TABLE "AulaProgresso" ADD CONSTRAINT "AulaProgresso_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AulaProgresso" ADD CONSTRAINT "AulaProgresso_aulaId_fkey" FOREIGN KEY ("aulaId") REFERENCES "Aula"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Escrito a mao (o Prisma nao modela CHECK nem RLS).

-- Perfil novo: a CHECK passa a aceitar 'Aluno' (so o cadastro aberto cria esse perfil).
ALTER TABLE "User" DROP CONSTRAINT "User_perfil_check";
ALTER TABLE "User" ADD CONSTRAINT "User_perfil_check" CHECK ("perfil" IN ('Administrador', 'Analista', 'Colaborador', 'Aluno'));

-- Limites de tamanho iguais aos do model (src/models/aula.model.ts). O formato fino da URL
-- (YouTube, Vimeo ou arquivo .mp4/.webm) e do model; aqui, a rede de seguranca: so https.
ALTER TABLE "Aula" ADD CONSTRAINT "Aula_titulo_check" CHECK (char_length(btrim("titulo")) BETWEEN 1 AND 120);
ALTER TABLE "Aula" ADD CONSTRAINT "Aula_descricao_check" CHECK (char_length(btrim("descricao")) BETWEEN 1 AND 2000);
ALTER TABLE "Aula" ADD CONSTRAINT "Aula_videoUrl_check" CHECK ("videoUrl" LIKE 'https://%' AND char_length("videoUrl") <= 500);
ALTER TABLE "Aula" ADD CONSTRAINT "Aula_fonte_check" CHECK ("fonte" IS NULL OR char_length(btrim("fonte")) BETWEEN 1 AND 300);
ALTER TABLE "Aula" ADD CONSTRAINT "Aula_ordem_check" CHECK ("ordem" BETWEEN 1 AND 10000);

-- RLS sem politicas: so o dono das tabelas (a API) le e escreve.
ALTER TABLE "Aula" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AulaProgresso" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CadastroAlunoPedido" ENABLE ROW LEVEL SECURITY;

-- DT13: objeto novo nasce fechado para a API REST do Supabase (o RLS nao barra TRUNCATE).
-- Os papeis so existem no Supabase.
DO $$
DECLARE papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON "Aula", "AulaProgresso", "CadastroAlunoPedido" FROM %I', papel);
    END IF;
  END LOOP;
END $$;

-- Aulas de exemplo. Texto proprio do Baluarte; os videos sao do projeto Cidadao na Rede, do
-- NIC.br (canal NICbrvideos no YouTube), so como link em modo embed, com a fonte citada. Gravar
-- e curar as aulas definitivas e do Leo (o Administrador edita ou exclui estas pela tela).
INSERT INTO "Aula" ("id", "titulo", "descricao", "videoUrl", "fonte", "ordem", "criadoEm", "atualizadoEm") VALUES
('aula-exemplo-1', 'Links desconhecidos: pare antes de clicar',
 'O phishing chega por e-mail, SMS ou aplicativo de mensagem fingindo ser alguém de confiança: o banco, a transportadora, o RH. O objetivo é fazer você clicar num link ou abrir um anexo com pressa. Antes de clicar, pare e confira: o remetente é mesmo quem diz ser? O endereço do link (passe o mouse por cima) leva ao site oficial? A mensagem cria urgência ou ameaça? Na dúvida, não clique: abra o site ou o aplicativo oficial digitando o endereço você mesmo e procure lá o aviso. No trabalho, reporte a mensagem à equipe de segurança.',
 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE',
 'Vídeo "Não clique em links desconhecidos", projeto Cidadão na Rede, NIC.br (https://cidadaonarede.nic.br/pt/videos/nao-clique-em-links-desconhecidos)',
 1, '2026-12-04T18:00:00Z', '2026-12-04T18:00:00Z'),
('aula-exemplo-2', 'Senhas seguras',
 'Uma senha boa é longa e difícil de adivinhar, mas fácil de lembrar para você. Frases com várias palavras costumam ser melhores do que uma palavra curta cheia de símbolos. Evite dados pessoais (nome, data de nascimento, nome do time ou do pet), sequências do teclado e senhas já vazadas. Nunca conte a sua senha a ninguém: nenhuma equipe de suporte legítima pede a senha. Sempre que o serviço oferecer, ligue a verificação em duas etapas: mesmo que a senha vaze, o atacante ainda precisa do segundo fator.',
 'https://www.youtube-nocookie.com/embed/WCtw4hBC1F4',
 'Vídeo "Senhas seguras", projeto Cidadão na Rede, NIC.br (https://cidadaonarede.nic.br/pt/videos/senhas-seguras)',
 2, '2026-12-04T18:00:00Z', '2026-12-04T18:00:00Z'),
('aula-exemplo-3', 'Uma senha para cada conta',
 'Quando um site é invadido, as senhas vazadas são testadas automaticamente em outros serviços. Se você usa a mesma senha no e-mail pessoal, na rede social e no sistema da empresa, um único vazamento abre todas as portas. Use uma senha diferente para cada conta, a começar pelo e-mail, que serve para recuperar todas as outras. Um gerenciador de senhas resolve o problema de memorizar: você guarda uma senha-mestra forte e ele cria e lembra as demais.',
 'https://www.youtube-nocookie.com/embed/Ca4lgeJllAA',
 'Vídeo "Senhas variadas", projeto Cidadão na Rede, NIC.br (https://cidadaonarede.nic.br/pt/videos/senhas-variadas)',
 3, '2026-12-04T18:00:00Z', '2026-12-04T18:00:00Z'),
('aula-exemplo-4', 'Cuide do seu e-mail',
 'O e-mail é a chave das suas outras contas: quem controla a sua caixa consegue redefinir as senhas de quase todos os serviços. Proteja-o com uma senha exclusiva e verificação em duas etapas, mantenha atualizados os dados de recuperação e desconfie de mensagens pedindo que você "confirme a conta" ou "evite o bloqueio". Revise de tempos em tempos os aparelhos conectados e as regras de encaminhamento da caixa: uma regra desconhecida pode estar copiando os seus e-mails para outra pessoa.',
 'https://www.youtube-nocookie.com/embed/KCU8zw2VWuA',
 'Vídeo "Cuide de seu e-mail", projeto Cidadão na Rede, NIC.br (https://cidadaonarede.nic.br/pt/videos/cuide-de-seu-e-mail)',
 4, '2026-12-04T18:00:00Z', '2026-12-04T18:00:00Z');
