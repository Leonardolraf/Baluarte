import { expect, test } from '@playwright/test';
import { clearSession, login, toast } from './helpers';

// W04 (US-013) — "Alertas" (camada mock): o Analista cria um alerta de CVSS pelo menu (com a
// validação inline do limiar do DRS) e o vê ativo; o Administrador abre o sino, vê o disparo e
// segue para os detalhes. O Colaborador não tem o menu nem o sino.

test.describe('Alertas automáticos', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
  });

  test('analista cria o alerta: limiar inválido é recusado, válido entra ativo', async ({ page }) => {
    await login(page, 'analyst');
    await page.getByRole('link', { name: 'Alertas' }).click();
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(page.getByRole('heading', { name: 'Alertas', exact: true })).toBeVisible();

    await page.getByRole('button', { name: /Novo Alerta/ }).click();
    await page.getByLabel(/Nome do alerta/).fill('Crítico no portal');
    await page.getByLabel(/Valor de referência/).fill('12');
    await page.getByRole('button', { name: 'Salvar Alerta' }).click();
    await expect(page.getByText('Informe um valor numérico válido para o limiar.')).toBeVisible();
    await expect(page.getByLabel(/Valor de referência/)).toHaveAttribute('aria-invalid', 'true');

    await page.getByLabel(/Valor de referência/).fill('9');
    await page.getByRole('button', { name: 'Salvar Alerta' }).click();
    await expect(toast(page, /Alerta configurado com sucesso/)).toBeVisible();
    const item = page
      .getByRole('list', { name: 'Alertas configurados' })
      .getByRole('listitem')
      .filter({ hasText: 'Crítico no portal' });
    await expect(item).toContainText('Ativo');
    await expect(item).toContainText('CVSS ≥ 9.0 · E-mail');
  });

  test('administrador vê o disparo no sino e abre os detalhes', async ({ page }) => {
    await login(page, 'admin');
    const sino = page.getByTestId('alert-bell');
    await expect(sino).toHaveAccessibleName('Alertas: 1 não lido');
    await sino.click();
    await page
      .getByRole('link', { name: /Alerta disparado: Vulnerabilidade crítica\. Clique para ver detalhes\./ })
      .click();
    await expect(page).toHaveURL(/\/vulnerabilities\/vuln-001$/);
    await expect(sino).toHaveAccessibleName('Alertas');
  });

  test('colaborador não tem o menu nem o sino', async ({ page }) => {
    await login(page, 'collaborator');
    await expect(page.getByRole('link', { name: 'Alertas' })).toHaveCount(0);
    await expect(page.getByTestId('alert-bell')).toHaveCount(0);
  });
});
