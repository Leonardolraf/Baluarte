import { expect, test } from '@playwright/test';
import { clearSession, login } from './helpers';

// #12 — plataforma pública de videoaulas, na camada mock. O estado do mock vive na página, então
// o fluxo de cadastro → confirmação → entrada segue por navegação dentro do app (sem recarregar).
// Os players externos são respondidos localmente: nenhum teste depende da rede.
test.describe('Área pública de aulas', () => {
  test.beforeEach(async ({ page }) => {
    await clearSession(page);
    await page.route(/youtube-nocookie\.com|player\.vimeo\.com/, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<p>player</p>' }),
    );
  });

  test('cadastro aberto, confirmação do e-mail com senha nova e o curso com progresso', async ({ page }) => {
    await page.goto('/aulas');
    await expect(page.getByRole('heading', { name: 'Entrar nas aulas' })).toBeVisible();
    await page.getByRole('link', { name: 'Cadastre-se' }).click();

    await page.getByLabel('Nome').fill('Pessoa Visitante');
    await page.getByLabel('E-mail').fill('visitante@exemplo.com');
    await page.getByRole('button', { name: 'Cadastrar' }).click();
    await expect(page.getByRole('status')).toContainText('Se o e-mail puder ser cadastrado');
    await page.getByRole('link', { name: 'Confirmar e criar senha' }).click();

    await expect(page.getByText('Confirme o e-mail visitante@exemplo.com')).toBeVisible();
    await page.getByLabel('Senha', { exact: false }).first().fill('Visita@2026');
    await page.getByLabel('Repita a senha').fill('Visita@2026');
    await page.getByRole('button', { name: 'Confirmar e criar senha' }).click();
    await expect(page.getByRole('heading', { name: 'E-mail confirmado' })).toBeVisible();
    await page.getByRole('link', { name: 'Entrar nas aulas' }).click();

    await page.getByLabel('E-mail').fill('visitante@exemplo.com');
    await page.getByLabel('Senha').fill('Visita@2026');
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByRole('heading', { name: 'Aulas de segurança' })).toBeVisible();
    await expect(page.getByText('0 de 4 aulas concluídas')).toBeVisible();
    await expect(
      page.locator('iframe[src="https://www.youtube-nocookie.com/embed/KoimlJYKiHE"]'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nova aula' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Marcar como concluída' }).click();
    await expect(page.getByText('1 de 4 aulas concluídas')).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Aulas do curso' })
      .getByRole('button', { name: /Cuide do seu e-mail/ })
      .click();
    await expect(page.getByRole('heading', { name: '4. Cuide do seu e-mail' })).toBeVisible();

    // A área não oferece caminho para o painel: o menu interno não existe aqui.
    await expect(page.getByRole('link', { name: /Dashboard/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Sair' }).click();
    await expect(page.getByRole('heading', { name: 'Entrar nas aulas' })).toBeVisible();
  });

  test('o Administrador logado no painel gerencia as aulas na mesma área', async ({ page }) => {
    await login(page, 'admin');
    await page.goto('/aulas');
    await page.getByRole('button', { name: 'Nova aula' }).click();
    const form = page.getByRole('form', { name: 'Nova aula' });
    await form.getByLabel('Título').fill('Golpe do falso suporte');
    await form.getByLabel('Descrição').fill('Ninguém do suporte pede a sua senha.');
    await form.getByLabel('URL do vídeo').fill('https://www.youtube.com/watch?v=WCtw4hBC1F4');
    await form.getByRole('button', { name: 'Salvar aula' }).click();
    const lista = page.getByRole('navigation', { name: 'Aulas do curso' });
    await lista.getByRole('button', { name: /Golpe do falso suporte/ }).click();
    await expect(
      page.locator('iframe[src="https://www.youtube-nocookie.com/embed/WCtw4hBC1F4"]'),
    ).toBeVisible();
  });
});
