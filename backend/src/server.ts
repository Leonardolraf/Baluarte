import 'dotenv/config';
import { app } from './app.js';
import { escutar } from './config/servidorHttp.js';
import { validarChavesJwt } from './services/token.service.js';
import { validarDominioInterno } from './models/dominio.model.js';

// Em producao, sem chave RSA do JWT adequada ou sem DOMINIO_INTERNO valido (DT28) o processo nem sobe.
validarChavesJwt();
validarDominioInterno();

const PORT = Number(process.env.PORT) || 8080;

// Com as opcoes de config/servidorHttp.ts (prazo do corpo aplicado por rota, nao globalmente).
await escutar(app, PORT);
console.log(`[Baluarte v2] API real ouvindo em http://localhost:${PORT}`);
