import { expect, test } from '@playwright/test';
import { clearSession, login } from './helpers';

// W01 — tela de varreduras na camada mock. O servidor simulado não tem worker nem scanner, então
// o modo real fica desligado (como o servidor de verdade sem VARREDURA_REAL=1): a tela não oferece
// a varredura real e a nova varredura sai marcada como simulada. A tela com o modo real ligado é
// coberta no Vitest (src/__tests__/ScanListPage.test.tsx), com a configuração do servidor simulada.

test.describe('Varreduras', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
  });

  test('sem modo real no servidor: só a simulada, marcada como tal', async ({ page }) => {
    await login(page, 'analyst');
    await page.goto('/scans');
    await expect(page.getByRole('heading', { name: 'Varreduras' })).toBeVisible();
    await expect(page.getByText('A execução é simulada no servidor.')).toBeVisible();
    await expect(page.getByLabel(/Varredura real/)).toHaveCount(0);

    const select = page.getByLabel('Ativo', { exact: true });
    await expect(select.locator('option', { hasText: 'srv-web-01' })).toHaveCount(1);
    await select.selectOption({
      label: (await select.locator('option', { hasText: 'srv-web-01' }).textContent())!.trim(),
    });
    await page.getByRole('button', { name: /Iniciar varredura/ }).click();

    const linha = page.getByRole('row').filter({ hasText: 'srv-web-01' }).first();
    await expect(linha).toContainText('Na fila');
    await expect(linha).toContainText('Simulada');
  });
});
