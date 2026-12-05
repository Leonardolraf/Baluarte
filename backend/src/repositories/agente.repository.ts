import { prisma } from '../config/db.js';
import { TIPO_ESTACAO } from '../models/dominio.model.js';
import type { DeteccaoMalware, FontePrograma, ItemDeteccao, ItemPorta, ItemPrograma, SistemaOperacional } from '../models/agente.model.js';

// Acesso ao banco do agente osquery (B07): estacoes (Workstation) e o inventario mais
// recente de cada uma (WorkstationSoftware, WorkstationPort).

export function buscarPorHostIdentifier(hostIdentifier: string) {
  return prisma.workstation.findUnique({ where: { hostIdentifier } });
}

export function buscarPorNodeKeyHash(nodeKeyHash: string) {
  return prisma.workstation.findUnique({ where: { nodeKeyHash } });
}

export async function hostDeAtivoEmUso(host: string): Promise<boolean> {
  return (await prisma.asset.count({ where: { host } })) > 0;
}

/** Inscricao nova: cria o ativo do tipo "Estação de trabalho" e a estacao juntos. */
export function criarComAtivo(dados: {
  ativo: { nome: string; host: string };
  hostIdentifier: string;
  nodeKeyHash: string;
  so: SistemaOperacional;
}) {
  return prisma.workstation.create({
    data: {
      hostIdentifier: dados.hostIdentifier,
      nodeKeyHash: dados.nodeKeyHash,
      ...dados.so,
      asset: { create: { nome: dados.ativo.nome, host: dados.ativo.host, tipo: TIPO_ESTACAO, status: 'Ativo' } },
    },
  });
}

/** Reinscricao da mesma estacao: chave nova (a anterior deixa de valer) e SO atualizado. */
export function reinscrever(id: string, nodeKeyHash: string, so: SistemaOperacional) {
  return prisma.workstation.update({ where: { id }, data: { nodeKeyHash, ...so, vistaEm: new Date() } });
}

export function marcarVista(id: string) {
  return prisma.workstation.update({ where: { id }, data: { vistaEm: new Date() } });
}

export function atualizarSistema(id: string, so: SistemaOperacional) {
  const agora = new Date();
  return prisma.workstation.update({ where: { id }, data: { ...so, vistaEm: agora, inventarioEm: agora } });
}

/** Troca os programas de uma fonte pela lista do snapshot mais recente. */
export function substituirProgramas(id: string, fonte: FontePrograma, itens: ItemPrograma[]) {
  const agora = new Date();
  return prisma.$transaction([
    prisma.workstationSoftware.deleteMany({ where: { workstationId: id, fonte } }),
    prisma.workstationSoftware.createMany({
      data: itens.map((i) => ({ ...i, fonte, workstationId: id, coletadoEm: agora })),
      skipDuplicates: true,
    }),
    prisma.workstation.update({ where: { id }, data: { vistaEm: agora, inventarioEm: agora } }),
  ]);
}

/** Troca as portas em escuta pela lista do snapshot mais recente. */
export function substituirPortas(id: string, itens: ItemPorta[]) {
  const agora = new Date();
  return prisma.$transaction([
    prisma.workstationPort.deleteMany({ where: { workstationId: id } }),
    prisma.workstationPort.createMany({
      data: itens.map((i) => ({ ...i, workstationId: id, coletadoEm: agora })),
      skipDuplicates: true,
    }),
    prisma.workstation.update({ where: { id }, data: { vistaEm: agora, inventarioEm: agora } }),
  ]);
}

/** Estacao com o inventario completo (base do cruzamento com vulnerabilidades, B14). */
export function inventario(id: string) {
  return prisma.workstation.findUnique({
    where: { id },
    include: {
      asset: true,
      programas: { orderBy: [{ fonte: 'asc' }, { nome: 'asc' }] },
      portas: { orderBy: [{ porta: 'asc' }, { protocolo: 'asc' }] },
    },
  });
}

// ---- Malware nas pastas de risco (W02) -----------------------------------------------

/** SHA-256 distintos que o ClamAV deu como AMEACA (B17), do mais recente ao mais antigo. */
export async function hashesDeAmeacas(limite: number): Promise<string[]> {
  const linhas = await prisma.fileScan.groupBy({
    by: ['sha256'],
    where: { resultado: 'AMEACA' },
    _max: { criadoEm: true },
    orderBy: { _max: { criadoEm: 'desc' } },
    take: limite,
  });
  return linhas.map((l) => l.sha256);
}

type Deteccao = { caminho: string; sha256: string | null; regras: string };

/**
 * Aplica o snapshot de uma deteccao (YARA ou HASH) da estacao, numa transacao com a linha da
 * estacao travada (dois envios do logger ao mesmo tempo nao duplicam nem se perdem):
 *  - caminho novo -> deteccao nova; caminho que estava com `removidaEm` -> volta a ativa (conta
 *    como nova para a auditoria, mantendo a primeira `detectadaEm`);
 *  - caminho que ja estava ativo -> so `vistaEm` (e SHA-256/regra, se mudaram);
 *  - ativa que nao veio -> `removidaEm` (nao apaga: e registro de seguranca).
 * Os instantes sao da aplicacao, um so por coleta.
 */
export async function registrarDeteccoes(
  workstationId: string,
  deteccao: DeteccaoMalware,
  itens: ItemDeteccao[],
): Promise<{ novas: Deteccao[]; removidas: Deteccao[]; ativas: number }> {
  const agora = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Workstation" WHERE "id" = ${workstationId} FOR UPDATE`;
    const existentes = await tx.workstationThreat.findMany({ where: { workstationId, deteccao } });
    const porCaminho = new Map(existentes.map((e) => [e.caminho, e]));
    const novas: Deteccao[] = [];
    const vieram = new Set<string>();
    for (const item of itens) {
      vieram.add(item.caminho);
      const atual = porCaminho.get(item.caminho);
      if (!atual) {
        await tx.workstationThreat.create({
          data: { workstationId, deteccao, ...item, detectadaEm: agora, vistaEm: agora },
        });
        novas.push(item);
      } else {
        await tx.workstationThreat.update({
          where: { id: atual.id },
          data: { sha256: item.sha256, regras: item.regras, vistaEm: agora, removidaEm: null },
        });
        if (atual.removidaEm) novas.push(item);
      }
    }
    const sumiram = existentes.filter((e) => !e.removidaEm && !vieram.has(e.caminho));
    if (sumiram.length)
      await tx.workstationThreat.updateMany({ where: { id: { in: sumiram.map((e) => e.id) } }, data: { removidaEm: agora } });
    await tx.workstation.update({ where: { id: workstationId }, data: { vistaEm: agora } });
    return {
      novas,
      removidas: sumiram.map((e) => ({ caminho: e.caminho, sha256: e.sha256, regras: e.regras })),
      ativas: itens.length,
    };
  });
}
