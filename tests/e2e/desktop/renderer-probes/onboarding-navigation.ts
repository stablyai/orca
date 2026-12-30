import { expect, type Page } from '@stablyai/playwright-test'

export async function chooseOnboardingAgentSurface(
  page: Page,
  surface: 'chat' | 'terminal' = 'terminal'
): Promise<void> {
  await expect(
    page.getByRole('heading', { name: 'How do you want to work with agents?', exact: true })
  ).toBeVisible({ timeout: 30_000 })
  const modal = page.locator('[data-onboarding-modal]')
  const name = surface === 'chat' ? /^Chat\b/ : /^Terminal\b/
  const option = modal.getByRole('radio', { name }).or(modal.getByRole('button', { name }))
  await option.click()
  await expect(
    option.and(modal.locator('[aria-checked="true"], [aria-pressed="true"]'))
  ).toBeVisible()
  await page
    .locator('footer')
    .getByRole('button', { name: /^Continue\b/ })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Pick your default agent', exact: true })
  ).toBeVisible()
}
