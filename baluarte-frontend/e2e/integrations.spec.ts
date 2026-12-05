import { expect, test } from '@playwright/test';
import { clearSession, login, toast } from './helpers';

// W03 (US-014) — "Integrações" (camada mock): o Administrador gera um token da API externa pelo
// menu, vê o token uma única vez no modal com o aviso do DRS, fecha, e revoga com confirmação.

test.describe('Integrações (tokens da API externa)', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
  });

  test('administrador gera o token, vê uma vez e revoga com confirmação', async ({ page }) => {
    await login(page, 'admin');
    await page.getByRole('link', { name: 'Integrações' }).click();
    await expect(page).toHaveURL(/\/integrations$/);
    await expect(page.getByRole('heading', { name: 'Integrações' })).toBeVisible();

    await page.getByLabel(/Descrição/).fill('Integração SIEM');
    await page.getByRole('checkbox', { name: /Vulnerabilidades/ }).check();
    await page.getByRole('checkbox', { name: /Dashboard/ }).check();
    await page.getByLabel('Validade').selectOption('30');
    await page.getByRole('button', { name: 'Gerar Token de API' }).click();

    const modal = page.getByRole('dialog', { name: 'Token de API gerado' });
    await expect(modal).toContainText(
      'Salve este token agora. Ele não será exibido novamente por segurança.',
    );
    const valor = await modal.getByTestId('api-token-value').inputValue();
    expect(valor).toMatch(/^blt_api_[\w-]+\.[\w-]+\.[\w-]+$/);
    await modal.getByRole('button', { name: 'Já salvei o token' }).click();
    await expect(modal).toHaveCount(0);

    const row = page.getByTestId('api-token-row').filter({ hasText: 'Integração SIEM' });
    await expect(row).toContainText(`…${valor.slice(-8)}`);
    await expect(row).toContainText('Ativo');
    await expect(row).toContainText('Nunca usado');
    await expect(page.locator('body')).not.toContainText(valor);

    await row.getByRole('button', { name: /Revogar/ }).click();
    const confirmar = page.getByRole('dialog', { name: /Revogar o token/ });
    await confirmar.getByRole('button', { name: 'Revogar' }).click();
    await expect(toast(page, /Token revogado com sucesso/)).toBeVisible();
    await expect(row).toContainText('Revogado');
    await expect(row.getByRole('button', { name: /Revogar/ })).toHaveCount(0);
  });

  test('analista não vê o item no menu nem abre a tela', async ({ page }) => {
    await login(page, 'analyst');
    await expect(page.getByRole('link', { name: 'Integrações' })).toHaveCount(0);
    await page.goto('/integrations');
    await expect(page.getByRole('heading', { name: 'Integrações' })).toHaveCount(0);
  });
});
