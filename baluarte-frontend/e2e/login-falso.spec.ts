import { expect, test } from '@playwright/test';
import { clearSession } from './helpers';

// #7 — página de login falsa da campanha de phishing simulado, na camada mock.
// No mock o token do link é o id do destinatário: `camp-001-r-01` é um destinatário semeado da
// campanha de urgência. O fluxo é: cair na página falsa, "entrar" e cair no treinamento com o
// aviso de conscientização. A senha digitada nunca sai do navegador (a prova de que o servidor
// só recebe o evento está no Vitest e no pentest do backend).

const LINK = 'camp-001-r-01';

test.describe('Login falso da campanha (#7)', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
  });

  test('da página falsa ao treinamento, com o aviso de que caiu num site falso', async ({ page }) => {
    await page.goto(`/t/${LINK}/acesso`);

    await expect(page.getByRole('heading', { name: 'Acesse sua conta' })).toBeVisible();
    await page.getByLabel(/e-mail/i).fill('vitima@empresa.com');
    await page.getByLabel(/senha/i).fill('SenhaSuperSecreta123');
    await page.getByRole('button', { name: 'Entrar' }).click();

    // Cai no treinamento do template, com o aviso de conscientização.
    await expect(page).toHaveURL(new RegExp(`/t/${LINK}$`));
    await expect(page.getByRole('alert')).toContainText(/simulação de phishing/i);
    await expect(page.getByText(/página falsa/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Reconhecendo golpes de urgência' })).toBeVisible();
  });

  test('link inválido mostra aviso em vez do formulário', async ({ page }) => {
    await page.goto('/t/nao-existe/acesso');
    await expect(page.getByRole('heading', { name: 'Link inválido' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Entrar' })).toHaveCount(0);
  });
});
