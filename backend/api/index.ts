import { app } from '../src/app.js';
import { validarChavesJwt } from '../src/services/token.service.js';
import { validarDominioInterno } from '../src/models/dominio.model.js';

// Fail-fast igual ao servidor de longa duracao: sem chave RSA do JWT valida em producao,
// a funcao nao atende requisicao nenhuma (melhor 500 ruidoso que token fraco valido).
validarChavesJwt();
validarDominioInterno();

// O runtime Node da Vercel aceita o app Express como handler (req, res).
export default app;
