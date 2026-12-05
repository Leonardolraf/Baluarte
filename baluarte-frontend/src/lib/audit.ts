// Rótulos das ações da trilha de auditoria (RN-008). O servidor grava códigos
// (`CRIAR_ATIVO`); a tela mostra o rótulo conhecido e, para uma ação que ainda não está
// aqui (ex.: uma funcionalidade nova no backend), deriva um rótulo legível do próprio
// código — a tela e o filtro aceitam ações novas sem mudança de código.

export const AUDIT_ACTION_LABEL: Record<string, string> = {
  LOGIN: 'Login',
  LOGIN_BLOQUEADO: 'Login bloqueado',
  LOGOUT: 'Logout',
  ALTERAR_SENHA: 'Alteração de senha',
  SOLICITAR_RESET_SENHA: 'Pedido de redefinição de senha',
  REDEFINIR_SENHA: 'Redefinição de senha',
  ACEITAR_CONVITE: 'Convite aceito',
  ENVIAR_CONVITE: 'Convite enviado',
  ENVIAR_RESET_SENHA: 'Redefinição de senha enviada',
  CRIAR_USUARIO: 'Usuário criado',
  ATUALIZAR_USUARIO: 'Usuário alterado',
  EXCLUIR_USUARIO: 'Usuário excluído',
  CRIAR_DEPARTAMENTO: 'Departamento criado',
  EXCLUIR_DEPARTAMENTO: 'Departamento excluído',
  CRIAR_ATIVO: 'Ativo cadastrado',
  INICIAR_VARREDURA: 'Varredura iniciada',
  CANCELAR_VARREDURA: 'Varredura cancelada',
  REPETIR_VARREDURA: 'Varredura repetida',
  ALTERAR_STATUS_VULNERABILIDADE: 'Status de vulnerabilidade alterado',
  EXPORTAR_RELATORIO_VULNERABILIDADES: 'Relatório de vulnerabilidades exportado',
  CRIAR_ALERTA: 'Alerta criado',
  ATIVAR_ALERTA: 'Alerta ativado',
  PAUSAR_ALERTA: 'Alerta pausado',
  EXCLUIR_ALERTA: 'Alerta excluído',
  LER_ALERTAS: 'Alertas marcados como lidos',
  CRIAR_CAMPANHA: 'Campanha criada',
  ENVIAR_CAMPANHA: 'Campanha enviada',
  EXCLUIR_CAMPANHA: 'Campanha excluída',
  CONCLUIR_TREINAMENTO: 'Treinamento concluído',
  CLIQUE_LINK_PHISHING: 'Clique no link de phishing',
  REPORTAR_PHISHING: 'Phishing reportado',
  ANALISAR_ARQUIVO: 'Arquivo analisado',
  INSCREVER_ESTACAO: 'Estação inscrita',
  DETECTAR_MALWARE_ESTACAO: 'Arquivo malicioso detectado na estação',
  MALWARE_ESTACAO_FORA_DA_COLETA: 'Arquivo malicioso não encontrado na coleta',
  APLICAR_RETENCAO_AUDITORIA: 'Retenção da auditoria aplicada',
  REGISTRAR_CIENCIA_MONITORAMENTO: 'Ciência do aviso de monitoramento',
  CRIAR_TOKEN_API: 'Token da API externa gerado',
  USAR_TOKEN_API: 'Acesso pela API externa',
  TOKEN_API_RECUSADO: 'Token da API externa recusado',
  REVOGAR_TOKEN_API: 'Token da API externa revogado',
};

/** Rótulo da ação; código desconhecido vira "Coletar inventario" a partir de `COLETAR_INVENTARIO`. */
export function auditActionLabel(action: string): string {
  const known = AUDIT_ACTION_LABEL[action];
  if (known) return known;
  const words = action.trim().toLowerCase().replace(/_+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}
