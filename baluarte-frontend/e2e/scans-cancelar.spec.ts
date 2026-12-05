import { expect, test } from '@playwright/test';
import { clearSession, login } from './helpers';

// W09 — cancelar e repetir varredura web na tela /scans (camada mock): a varredura em curso
// do seed (db-central) é cancelada, o ativo fica livre, a cancelada é repetida e a nova entra
// em fila; o Colaborador não chega à tela.

test.describe('Varreduras: cancelar e repetir (W09)', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
  });

  test('analista cancela a varredura em curso e repete a cancelada', async ({ page }) => {
    await login(page, 'analyst');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' }).first();
    await nav.getByRole('link', { name: 'Varreduras' }).click();
    await expect(page).toHaveURL(/\/scans$/);
    await expect(page.getByRole('heading', { name: 'Varreduras' })).toBeVisible();

    const rows = page.getByRole('row').filter({ hasText: 'db-central' });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Em andamento');

    page.once('dialog', (dialog) => {
      expect(dialog.message()).toContain('Nenhum achado será gerado');
      void dialog.accept();
    });
    await rows.first().getByRole('button', { name: 'Cancelar a varredura de db-central' }).click();
    await expect(rows.first()).toContainText('Cancelada');
    await expect(page.getByTestId('scan-action-notice')).toHaveText(
      'Varredura de db-central cancelada. O ativo já pode receber uma nova varredura.',
    );
    // O ativo volta a ser oferecido para varredura.
    await expect(page.getByRole('option', { name: /^db-central/ })).toBeEnabled();

    await rows.first().getByRole('button', { name: 'Repetir a varredura de db-central' }).click();
    await expect(page.getByTestId('scan-action-notice')).toHaveText(
      'Nova varredura de db-central enfileirada.',
    );
    await expect(rows).toHaveCount(2);
    // A nova vem primeiro (mais recente), em fila e com Cancelar; o Repetir da antiga fica bloqueado.
    await expect(rows.nth(0)).toContainText('Em fila');
    await expect(rows.nth(0).getByRole('button', { name: /Cancelar a varredura/ })).toBeVisible();
    await expect(rows.nth(1)).toContainText('Cancelada');
    await expect(rows.nth(1).getByRole('button', { name: /Repetir a varredura/ })).toBeDisabled();
  });

  test('cancelamento recusado na confirmação não muda nada', async ({ page }) => {
    await login(page, 'analyst');
    await page
      .getByRole('navigation', { name: 'Navegação principal' })
      .first()
      .getByRole('link', { name: 'Varreduras' })
      .click();
    const row = page.getByRole('row').filter({ hasText: 'db-central' }).first();
    await expect(row).toContainText('Em andamento');
    page.once('dialog', (dialog) => void dialog.dismiss());
    await row.getByRole('button', { name: /Cancelar a varredura/ }).click();
    await expect(row).toContainText('Em andamento');
    await expect(page.getByTestId('scan-action-notice')).toHaveText('');
  });
});
