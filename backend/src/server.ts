import 'dotenv/config';
import { app } from './app.js';
import { escutar } from './config/servidorHttp.js';
import { validarChavesJwt } from './services/token.service.js';
import { validarDominioInterno, validarTravaDominio } from './models/dominio.model.js';
import { iniciarDisparoAutomatico } from './services/disparoCampanha.service.js';
import { iniciarAvaliacaoAutomatica } from './services/disparoAlerta.service.js';

// Em producao, sem chave RSA do JWT adequada ou sem DOMINIO_INTERNO valido (DT28), ou com
// CAMPANHA_SEM_TRAVA_DOMINIO ligado (DT19/DT38), o processo nem sobe.
validarChavesJwt();
validarDominioInterno();
validarTravaDominio();

const PORT = Number(process.env.PORT) || 8080;

// Com as opcoes de config/servidorHttp.ts (prazo do corpo aplicado por rota, nao globalmente).
await escutar(app, PORT);
console.log(`[Baluarte v2] API real ouvindo em http://localhost:${PORT}`);

// W05: worker do disparo de campanhas agendadas, so no processo de servidor (a funcao serverless
// da Vercel importa o app, nao este arquivo, e la vale a avaliacao na leitura).
// CAMPANHA_DISPARO_AUTOMATICO=0 desliga.
iniciarDisparoAutomatico();

// W04: worker da avaliacao dos alertas automaticos (mesmo raciocinio; a leitura e o fallback).
// ALERTAS_AVALIACAO_AUTOMATICA=0 desliga.
iniciarAvaliacaoAutomatica();
