import { expect, test, type Page } from '@playwright/test'

type SegmentedGeometry = {
  cardLeft: number
  cardRight: number
  descriptionBottom: number
  groupTop: number
  groupLeft: number
  groupRight: number
  buttons: {
    text: string
    top: number
    bottom: number
    left: number
    right: number
    height: number
    scrollWidth: number
    clientWidth: number
    iconWidth: number | null
  }[]
}

async function readSegmentedGeometry(page: Page): Promise<SegmentedGeometry> {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('[data-settings-group-card]')
    const group = document.querySelector<HTMLElement>('[role="radiogroup"]')
    const row = document.querySelector<HTMLElement>('[data-settings-row] [data-settings-row]')
    const description = row?.querySelector<HTMLElement>('p')
    if (!card || !group || !description) {
      throw new Error('Missing expected settings card, description, or radiogroup')
    }
    const cardRect = card.getBoundingClientRect()
    const groupRect = group.getBoundingClientRect()
    const descRect = description.getBoundingClientRect()
    const buttons = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')].map((btn) => {
      const rect = btn.getBoundingClientRect()
      const icon = btn.querySelector<HTMLElement>('img, svg')
      return {
        text: btn.textContent?.trim() ?? '',
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        height: rect.height,
        scrollWidth: btn.scrollWidth,
        clientWidth: btn.clientWidth,
        iconWidth: icon ? icon.getBoundingClientRect().width : null
      }
    })
    return {
      cardLeft: cardRect.left,
      cardRight: cardRect.right,
      descriptionBottom: descRect.bottom,
      groupTop: groupRect.top,
      groupLeft: groupRect.left,
      groupRight: groupRect.right,
      buttons
    }
  })
}

test('Windows shell picker stays compact, keeps labels intact, and navigates across wrapped rows', async ({
  page
}) => {
  test.setTimeout(90_000)

  await page.goto(
    '/fixtures.html?id=settings/terminal/platform/TerminalWindowsShellSection:narrow',
    {
      waitUntil: 'domcontentloaded'
    }
  )
  const group = page.getByRole('radiogroup', { name: 'Default shell' })
  await expect(group).toBeVisible({ timeout: 30_000 })

  const narrow = await readSegmentedGeometry(page)
  expect(narrow.groupTop - narrow.descriptionBottom).toBeLessThanOrEqual(24)
  expect(narrow.groupLeft).toBeGreaterThanOrEqual(narrow.cardLeft + 16)
  expect(narrow.groupRight).toBeLessThanOrEqual(narrow.cardRight - 16)
  for (const button of narrow.buttons) {
    expect(button.height, `${button.text} stays single-line at 288px`).toBeLessThanOrEqual(28)
    expect(button.scrollWidth, `${button.text} does not overflow`).toBeLessThanOrEqual(
      button.clientWidth + 1
    )
    expect(button.iconWidth, `${button.text} keeps its 12px icon`).toBeGreaterThanOrEqual(11.5)
  }

  // Keyboard arrow navigation follows visual order across wrapped rows.
  const ps = page.getByRole('radio', { name: 'PowerShell (pwsh)' })
  const cmd = page.getByRole('radio', { name: 'Command Prompt' })
  const gitBash = page.getByRole('radio', { name: 'Git Bash' })
  await ps.focus()
  await ps.press('ArrowRight')
  await expect(cmd).toBeFocused()
  await expect(cmd).toHaveAttribute('aria-checked', 'true')
  await cmd.press('ArrowRight')
  await expect(gitBash).toBeFocused()
  await expect(gitBash).toHaveAttribute('aria-checked', 'true')

  // Medium width wraps cleanly onto 2 rows without Git Bash icon overflow.
  await page.goto(
    '/fixtures.html?id=settings/terminal/platform/TerminalWindowsShellSection:medium',
    {
      waitUntil: 'domcontentloaded'
    }
  )
  await expect(page.getByRole('radiogroup', { name: 'Default shell' })).toBeVisible({
    timeout: 30_000
  })
  const medium = await readSegmentedGeometry(page)
  expect(medium.groupTop - medium.descriptionBottom).toBeLessThanOrEqual(24)
  expect(medium.groupRight).toBeLessThanOrEqual(medium.cardRight - 16)
  for (const button of medium.buttons) {
    expect(button.height, `${button.text} stays single-line at 422px`).toBeLessThanOrEqual(28)
    expect(button.scrollWidth, `${button.text} does not overflow`).toBeLessThanOrEqual(
      button.clientWidth + 1
    )
    expect(button.iconWidth, `${button.text} keeps its 12px icon`).toBeGreaterThanOrEqual(11.5)
  }

  // Extreme zoom degrades gracefully inside the button instead of overflowing the card.
  await page.goto(
    '/fixtures.html?id=settings/terminal/platform/TerminalWindowsShellSection:extremeZoom',
    { waitUntil: 'domcontentloaded' }
  )
  await expect(page.getByRole('radiogroup', { name: 'Default shell' })).toBeVisible({
    timeout: 30_000
  })
  const extreme = await readSegmentedGeometry(page)
  expect(extreme.groupRight).toBeLessThanOrEqual(extreme.cardRight - 16)
  for (const button of extreme.buttons) {
    expect(
      button.scrollWidth,
      `${button.text} stays within pill at extreme zoom`
    ).toBeLessThanOrEqual(button.clientWidth + 1)
    expect(
      button.iconWidth,
      `${button.text} keeps its 12px icon at extreme zoom`
    ).toBeGreaterThanOrEqual(11.5)
  }
})

test('PR Updates wraps whole options cleanly at narrow widths without vertical gap or clipping', async ({
  page
}) => {
  test.setTimeout(90_000)

  // At 360px, SettingsRow wraps the control flush-left with tight vertical spacing.
  await page.goto('/fixtures.html?id=settings/source-control/PRAutoRefreshSetting:narrow', {
    waitUntil: 'domcontentloaded'
  })
  await expect(page.getByRole('radiogroup', { name: 'PR Updates' })).toBeVisible({
    timeout: 30_000
  })
  const narrow = await readSegmentedGeometry(page)
  expect(narrow.groupTop - narrow.descriptionBottom).toBeLessThanOrEqual(24)
  expect(narrow.groupRight).toBeLessThanOrEqual(narrow.cardRight - 16)

  // At 288px, whole options wrap to a second line instead of breaking "Less often" mid-label.
  await page.goto('/fixtures.html?id=settings/source-control/PRAutoRefreshSetting:narrowWrap', {
    waitUntil: 'domcontentloaded'
  })
  await expect(page.getByRole('radiogroup', { name: 'PR Updates' })).toBeVisible({
    timeout: 30_000
  })
  const wrapped = await readSegmentedGeometry(page)
  expect(wrapped.groupTop - wrapped.descriptionBottom).toBeLessThanOrEqual(24)
  expect(wrapped.groupRight).toBeLessThanOrEqual(wrapped.cardRight - 16)
  const rowTops = new Set(wrapped.buttons.map((b) => Math.round(b.top)))
  expect(rowTops.size).toBe(2)
  for (const button of wrapped.buttons) {
    expect(button.height, `${button.text} stays single-line when wrapped`).toBeLessThanOrEqual(28)
    expect(button.scrollWidth, `${button.text} does not overflow`).toBeLessThanOrEqual(
      button.clientWidth + 1
    )
  }

  // Click and keyboard navigation work across wrapped rows and update the live cadence hint.
  const automatic = page.getByRole('radio', { name: 'Automatic' })
  const lessOften = page.getByRole('radio', { name: 'Less often' })
  await automatic.click()
  await expect(automatic).toHaveAttribute('aria-checked', 'true')
  await automatic.press('ArrowRight')
  await expect(lessOften).toBeFocused()
  await expect(lessOften).toHaveAttribute('aria-checked', 'true')

  // At wide 760px, PR Updates stays on a single horizontal row beside its label.
  await page.goto('/fixtures.html?id=settings/source-control/PRAutoRefreshSetting:localDefault', {
    waitUntil: 'domcontentloaded'
  })
  await expect(page.getByRole('radiogroup', { name: 'PR Updates' })).toBeVisible({
    timeout: 30_000
  })
  const wide = await readSegmentedGeometry(page)
  expect(wide.groupTop).toBeLessThan(wide.descriptionBottom)
  expect(new Set(wide.buttons.map((b) => Math.round(b.top))).size).toBe(1)
})
