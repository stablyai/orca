import { expect, type Page } from '@stablyai/playwright-test'

// Scope to the sidebar because Landing renders another Add project button when no workspace is open.
function sidebarHeaderActions(page: Page) {
  return page.locator('[data-sidebar-header-actions]')
}

export function workspaceCreateButtonLabel(locale = process.env.ORCA_E2E_LOCALE): string {
  return locale?.toLowerCase().startsWith('zh') ? '新工作区' : 'New workspace'
}

export async function openSidebarWorkspaceComposer(page: Page): Promise<void> {
  const createButton = sidebarHeaderActions(page).getByRole('button', {
    name: workspaceCreateButtonLabel(),
    exact: true
  })
  await expect(createButton).toBeVisible()
  await createButton.click()
}
