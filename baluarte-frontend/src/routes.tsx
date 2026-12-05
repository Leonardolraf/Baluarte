import { lazy, Suspense, type ReactNode } from 'react';
import { type RouteObject } from 'react-router-dom';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { AppLayout } from '@/components/Layout/AppLayout';
import { PublicLayout } from '@/components/Layout/PublicLayout';
import { LoadingSpinner } from '@/components/LoadingSpinner';
import { EmptyState } from '@/components/EmptyState';
import { ROUTE_ROLES } from '@/lib/roles';

// Páginas carregadas sob demanda (code-splitting por rota).
const LoginPage = lazy(() => import('@/pages/Auth/LoginPage'));
const ResetPasswordPage = lazy(() => import('@/pages/Auth/ResetPasswordPage'));
const AboutPage = lazy(() => import('@/pages/About/AboutPage'));
const HomePage = lazy(() => import('@/pages/Home/HomePage'));
const DashboardPage = lazy(() => import('@/pages/Dashboard/DashboardPage'));
const VulnListPage = lazy(() => import('@/pages/Vulnerabilities/VulnListPage'));
const VulnDetailPage = lazy(() => import('@/pages/Vulnerabilities/VulnDetailPage'));
const AssetListPage = lazy(() => import('@/pages/Assets/AssetListPage'));
const AssetFormPage = lazy(() => import('@/pages/Assets/AssetFormPage'));
const ScanListPage = lazy(() => import('@/pages/Scans/ScanListPage'));
const StationListPage = lazy(() => import('@/pages/Stations/StationListPage'));
const StationDetailPage = lazy(() => import('@/pages/Stations/StationDetailPage'));
const StationEnrollmentPage = lazy(() => import('@/pages/Stations/StationEnrollmentPage'));
const FileAnalysisPage = lazy(() => import('@/pages/Files/FileAnalysisPage'));
const CampaignListPage = lazy(() => import('@/pages/Campaigns/CampaignListPage'));
const CampaignFormPage = lazy(() => import('@/pages/Campaigns/CampaignFormPage'));
const CampaignDetailPage = lazy(() => import('@/pages/Campaigns/CampaignDetailPage'));
const TrainingPage = lazy(() => import('@/pages/Training/TrainingPage'));
const ReportPhishingPage = lazy(() => import('@/pages/Training/ReportPhishingPage'));
const FakeLoginPage = lazy(() => import('@/pages/Training/FakeLoginPage'));
const TrainedCollaboratorsPage = lazy(() => import('@/pages/Training/TrainedCollaboratorsPage'));
const UserManagementPage = lazy(() => import('@/pages/Users/UserManagementPage'));
const UserFormPage = lazy(() => import('@/pages/Users/UserFormPage'));
const AuditLogPage = lazy(() => import('@/pages/Audit/AuditLogPage'));
const IntegrationsPage = lazy(() => import('@/pages/Integrations/IntegrationsPage'));
const AlertsPage = lazy(() => import('@/pages/Alerts/AlertsPage'));
const SettingsPage = lazy(() => import('@/pages/Settings/SettingsPage'));
const MonitoringNoticePage = lazy(() => import('@/pages/Monitoring/MonitoringNoticePage'));
const AulasLayout = lazy(() => import('@/pages/Aulas/AulasLayout'));
const AulasPage = lazy(() => import('@/pages/Aulas/AulasPage'));
const AulasEntrarPage = lazy(() =>
  import('@/pages/Aulas/AulasAcessoPages').then((m) => ({ default: m.AulasEntrarPage })),
);
const AulasCadastroPage = lazy(() =>
  import('@/pages/Aulas/AulasAcessoPages').then((m) => ({ default: m.AulasCadastroPage })),
);
const AulasConfirmarPage = lazy(() =>
  import('@/pages/Aulas/AulasAcessoPages').then((m) => ({ default: m.AulasConfirmarPage })),
);

function page(element: ReactNode): ReactNode {
  return <Suspense fallback={<LoadingSpinner label="Carregando página…" />}>{element}</Suspense>;
}

function NotFound() {
  return (
    <EmptyState
      title="Página não encontrada"
      description="O endereço acessado não existe ou foi movido."
      action={{ label: 'Ir para o dashboard', to: '/dashboard' }}
      className="min-h-[60vh]"
    />
  );
}

/**
 * Hierarquia de rotas.
 *  - Públicas: /login, /reset-password, /definir-senha, /about, a área de aulas (/aulas, #12),
 *    /t/:token, /t/:token/acesso (login falso, #7) e /t/:token/reportar (links do e-mail simulado)
 *  - Protegidas (qualquer perfil): /dashboard, /files, /training/:id, /settings, /monitoring
 *  - Admin + Analista: /vulnerabilities[/:id], /assets[/new], /scans, /alerts, /stations[/:id], /trainings,
 *    /campaigns[/new|/:id]
 *  - Admin: /users, /users/new, /users/:id/edit, /audit, /integrations
 */
export const routes: RouteObject[] = [
  {
    // Plataforma pública de videoaulas (#12): casca e sessão próprias, fora do painel. A conta
    // Aluno do cadastro aberto só existe aqui; o servidor a recusa em todas as outras rotas.
    element: page(<AulasLayout />),
    children: [
      { path: '/aulas', element: page(<AulasPage />) },
      { path: '/aulas/entrar', element: page(<AulasEntrarPage />) },
      { path: '/aulas/cadastro', element: page(<AulasCadastroPage />) },
      { path: '/aulas/confirmar', element: page(<AulasConfirmarPage />) },
    ],
  },
  {
    element: <PublicLayout />,
    children: [
      { path: '/login', element: page(<LoginPage />) },
      { path: '/reset-password', element: page(<ResetPasswordPage />) },
      // Link do convite por e-mail: mesma tela, com o texto de primeira senha.
      { path: '/definir-senha', element: page(<ResetPasswordPage />) },
      // Melhoria 11: apresentação pública. A raiz `/` renderiza a HomePage para TODO MUNDO,
      // com ou sem sessão (decisão do Leo em 20/10, revendo a de 14/10 que a mantinha em
      // /home): a página é a porta de entrada da demonstração. O CTA "Entrar" leva ao /login,
      // e o login segue jogando no /dashboard; quem já tem sessão vê o atalho "Ir ao
      // dashboard" na própria página. `/home` continua servindo a mesma página, para não
      // quebrar links existentes.
      { path: '/', element: page(<HomePage />) },
      { path: '/home', element: page(<HomePage />) },
      { path: '/about', element: page(<AboutPage />) },
      // Links do e-mail simulado da campanha (token aleatório por destinatário, sem login):
      // abrir o treinamento (registra o clique) e reportar o e-mail suspeito.
      { path: '/t/:token', element: page(<TrainingPage viaLink />) },
      { path: '/t/:token/acesso', element: page(<FakeLoginPage />) },
      { path: '/t/:token/reportar', element: page(<ReportPhishingPage />) },
    ],
  },
  {
    element: <ProtectedRoute />,
    children: [
      {
        element: <AppLayout />,
        children: [
          // Áreas abertas aos três perfis (ROUTE_ROLES.dashboard/files/training/settings/monitoring);
          // o teste de coerência menu × rotas (globalSearch.test.tsx) falha se uma delas fechar
          // no menu sem ganhar guarda aqui.
          { path: '/dashboard', element: page(<DashboardPage />) },
          { path: '/files', element: page(<FileAnalysisPage />) },
          { path: '/training/:id', element: page(<TrainingPage />) },
          { path: '/settings', element: page(<SettingsPage />) },
          // Aviso de monitoramento da estação (B18): texto, ciência e, para o Administrador, a lista.
          { path: '/monitoring', element: page(<MonitoringNoticePage />) },
          // Uma guarda por área, cada uma com a sua chave de ROUTE_ROLES: é a mesma chave que o
          // menu e as sugestões da busca do topo leem (Sidebar/navigation.tsx), então o que a
          // busca oferece nunca diverge do que a rota deixa abrir (#27).
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.vulnerabilities} />,
            children: [
              { path: '/vulnerabilities', element: page(<VulnListPage />) },
              { path: '/vulnerabilities/:id', element: page(<VulnDetailPage />) },
            ],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.assets} />,
            children: [
              { path: '/assets', element: page(<AssetListPage />) },
              { path: '/assets/new', element: page(<AssetFormPage />) },
            ],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.alerts} />,
            children: [{ path: '/alerts', element: page(<AlertsPage />) }],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.scans} />,
            children: [{ path: '/scans', element: page(<ScanListPage />) }],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.trainings} />,
            children: [{ path: '/trainings', element: page(<TrainedCollaboratorsPage />) }],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.campaigns} />,
            children: [
              { path: '/campaigns', element: page(<CampaignListPage />) },
              { path: '/campaigns/new', element: page(<CampaignFormPage />) },
              { path: '/campaigns/:id', element: page(<CampaignDetailPage />) },
            ],
          },
          {
            // Estações monitoradas pelo agente osquery (B13).
            element: <ProtectedRoute roles={ROUTE_ROLES.stations} />,
            children: [
              { path: '/stations', element: page(<StationListPage />) },
              { path: '/stations/:id', element: page(<StationDetailPage />) },
            ],
          },
          {
            // Código de vínculo do instalador do agente (#9): só Administrador. Rota estática,
            // então o React Router a prefere a /stations/:id.
            element: <ProtectedRoute roles={ROUTE_ROLES.stationEnrollment} />,
            children: [{ path: '/stations/enroll', element: page(<StationEnrollmentPage />) }],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.users} />,
            children: [
              { path: '/users', element: page(<UserManagementPage />) },
              { path: '/users/new', element: page(<UserFormPage />) },
              { path: '/users/:id/edit', element: page(<UserFormPage />) },
            ],
          },
          {
            element: <ProtectedRoute roles={ROUTE_ROLES.audit} />,
            children: [{ path: '/audit', element: page(<AuditLogPage />) }],
          },
          {
            // Tokens da API externa (W03, US-014): só Administrador.
            element: <ProtectedRoute roles={ROUTE_ROLES.integrations} />,
            children: [{ path: '/integrations', element: page(<IntegrationsPage />) }],
          },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
];
