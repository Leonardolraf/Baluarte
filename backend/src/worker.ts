import 'dotenv/config';
import { intervaloWorkerMs, validarConfiguracaoReal } from './config/scannerReal.js';
import { prisma } from './config/db.js';
import { pedirEncerramento, processarProxima } from './services/varreduraReal.service.js';

// Worker da varredura web REAL (W01): processo separado da API (servico `scanner-worker` do perfil
// `varredura-real` do Compose). Uma varredura por vez. Recusa subir com o modo real desligado ou
// com a configuracao invalida (allowlist vazia ou fora do formato, sem chave do ZAP).

try {
  const { alvos, ferramentas } = validarConfiguracaoReal();
  console.log(`[worker] varredura real ligada: ${ferramentas.join(' + ')}; alvos autorizados: ${alvos.map((a) => a.url).join(', ')}`);
} catch (e) {
  console.error(`[worker] não sobe: ${(e as Error).message}`);
  process.exit(1);
}

let parar = false;
for (const sinal of ['SIGTERM', 'SIGINT'] as const)
  process.on(sinal, () => {
    parar = true;
    pedirEncerramento();
  });

while (!parar) {
  try {
    const id = await processarProxima();
    if (id) console.log(`[worker] varredura ${id} processada`);
    else await new Promise((r) => setTimeout(r, intervaloWorkerMs()));
  } catch (e) {
    // Falha de banco, por exemplo: espera e tenta de novo (a varredura pega fica para o abandono).
    console.error('[worker] falha no ciclo', e);
    await new Promise((r) => setTimeout(r, intervaloWorkerMs()));
  }
}
await prisma.$disconnect();
console.log('[worker] encerrado');
