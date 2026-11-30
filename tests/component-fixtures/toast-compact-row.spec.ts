import { expect, test, type Page } from '@playwright/test'

// Compact-row toasts (ui/sonner fixtures): every toast hugs its copy between 15rem and 22.25rem, shares
// the corner's right edge at every window width, and folded toasts take the front toast's width.

const TOLERANCE = 0.5
const MAX_WIDTH = 356
const MIN_WIDTH = 240
const LOAD_TIMEOUT = 30_000

type Box = { left: number; right: number; top: number; bottom: number; width: number }
type ToastReading = {
  title: string
  front: boolean
  expanded: boolean
  box: Box
  iconLeft: number | null
  titleBox: Box
  close: Box | null
  buttons: Box[]
}

async function openFixture(
  page: Page,
  name: string,
  width: number,
  theme: 'light' | 'dark' = 'light'
): Promise<void> {
  await page.setViewportSize({ width, height: 560 })
  await page.goto(`/fixtures.html?id=ui/sonner:${name}&theme=${theme}`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: LOAD_TIMEOUT
  })
  await expect(page.locator('[data-sonner-toast][data-mounted="true"]').first()).toBeVisible({
    timeout: LOAD_TIMEOUT
  })
}

function readToasts(page: Page): Promise<{ toaster: Box; frame: Box; toasts: ToastReading[] }> {
  return page.evaluate(() => {
    const box = (element: Element): Box => {
      const { left, right, top, bottom, width } = element.getBoundingClientRect()
      return { left, right, top, bottom, width }
    }
    const shown = (element: Element | null): element is Element =>
      element !== null && getComputedStyle(element).display !== 'none'
    const toasts = [...document.querySelectorAll('[data-sonner-toast]')].map((toast) => {
      const icon = toast.querySelector('[data-icon]')
      const close = toast.querySelector('[data-close-button]')
      return {
        title: toast.querySelector('[data-title]')?.textContent ?? '',
        front: toast.getAttribute('data-front') === 'true',
        expanded: toast.getAttribute('data-expanded') === 'true',
        box: box(toast),
        iconLeft: icon ? icon.getBoundingClientRect().left : null,
        titleBox: box(toast.querySelector('[data-title]')!),
        close: shown(close) ? box(close) : null,
        buttons: [...toast.querySelectorAll('[data-button]')].map(box)
      }
    })
    const toaster = document.querySelector('[data-sonner-toaster]')!
    // The fixture pins the fixed-position toaster to its transformed frame, which stands in for the window.
    const frame = toaster.closest('[style*="translateZ"]') ?? document.body
    return { toaster: box(toaster), frame: box(frame), toasts }
  })
}

function byTitle(toasts: ToastReading[], title: string): ToastReading {
  const toast = toasts.find((candidate) => candidate.title.startsWith(title))
  if (!toast) {
    throw new Error(`No toast titled ${title}`)
  }
  return toast
}

for (const width of [600, 800, 1280]) {
  test(`toasts hug their copy and share the corner's right edge at ${width}px`, async ({
    page
  }) => {
    await openFixture(page, `compactRow${width}`, width)
    const { toaster, frame, toasts } = await readToasts(page)
    expect(toasts).toHaveLength(4)
    // No full-width layout at 600px and below: the corner keeps its 16px inset and 356px cap.
    expect(Math.abs(toaster.width - MAX_WIDTH)).toBeLessThanOrEqual(TOLERANCE)
    expect(Math.abs(toaster.right - (frame.right - 16))).toBeLessThanOrEqual(TOLERANCE)
    for (const toast of toasts) {
      expect(Math.abs(toast.box.right - toaster.right), toast.title).toBeLessThanOrEqual(TOLERANCE)
      expect(toast.box.width, toast.title).toBeLessThanOrEqual(MAX_WIDTH + TOLERANCE)
    }
    const icons = new Set(toasts.map((toast) => Math.round(toast.iconLeft! - toast.box.left)))
    expect([...icons], 'the icon column sits at the same inset in every toast').toEqual([13])

    const long = byTitle(toasts, "Couldn't reconnect")
    expect(Math.abs(long.box.width - MAX_WIDTH)).toBeLessThanOrEqual(TOLERANCE)
    const error = byTitle(toasts, "Couldn't open Home")
    expect(error.box.width).toBeGreaterThanOrEqual(MIN_WIDTH - TOLERANCE)
    expect(error.box.width).toBeLessThan(MAX_WIDTH - 40)

    // The close button sits inside the card, on the title row.
    expect(error.close).not.toBeNull()
    expect(error.close!.right).toBeLessThanOrEqual(error.box.right)
    expect(error.close!.top).toBeGreaterThanOrEqual(error.box.top)
    expect(error.close!.top).toBeLessThan(error.titleBox.bottom)

    // Retry sits on the title row, before the close button.
    const retry = byTitle(toasts, "Couldn't sync")
    expect(retry.buttons).toHaveLength(1)
    expect(retry.buttons[0]!.top).toBeLessThan(retry.titleBox.bottom)
    expect(retry.buttons[0]!.right).toBeLessThanOrEqual(retry.close!.left)

    // A one-line success is a small pill with no close button.
    const copied = byTitle(toasts, 'Link copied')
    expect(copied.close).toBeNull()
    expect(copied.box.width).toBeLessThan(MIN_WIDTH)
  })
}

test('folded toasts take the front toast width, and fan out at their own widths', async ({
  page
}) => {
  await openFixture(page, 'compactStackFolded', 600)
  const folded = await readToasts(page)
  const front = folded.toasts.find((toast) => toast.front)!
  expect(front.title).toBe('Link copied')
  const center = (box: Box): number => (box.left + box.right) / 2
  const layoutWidths = await page
    .locator('[data-sonner-toast]')
    .evaluateAll((elements) =>
      elements.map((element) => (element instanceof HTMLElement ? element.offsetWidth : 0))
    )
  for (const [index, toast] of folded.toasts.entries()) {
    expect(toast.expanded).toBe(false)
    // Folded toasts are scaled about their center, so compare centers and unscaled widths.
    expect(Math.abs(center(toast.box) - center(front.box)), toast.title).toBeLessThanOrEqual(1)
    expect(Math.abs(layoutWidths[index]! - front.box.width), toast.title).toBeLessThanOrEqual(1)
  }

  const frontToast = page.locator('[data-sonner-toast][data-front="true"]')
  await frontToast.hover()
  await expect(frontToast).toHaveAttribute('data-expanded', 'true')
  const expanded = await readToasts(page)
  const retry = byTitle(expanded.toasts, "Couldn't sync")
  const copied = byTitle(expanded.toasts, 'Link copied')
  const error = byTitle(expanded.toasts, "Couldn't open Home")
  expect(retry.box.width).toBeGreaterThan(copied.box.width + 100)
  expect(error.box.bottom).toBeLessThan(retry.box.top)
  expect(retry.box.bottom).toBeLessThan(copied.box.top)
})

test('a two-way choice puts both buttons under the copy, ending at the right edge', async ({
  page
}) => {
  await openFixture(page, 'compactKinds', 800)
  const { toasts } = await readToasts(page)
  const choice = byTitle(toasts, 'Sync the terminal theme')
  expect(choice.buttons).toHaveLength(2)
  // The copy stays beside its icon on the first row.
  expect(choice.titleBox.top - choice.box.top).toBeLessThan(16)
  for (const button of choice.buttons) {
    expect(button.top).toBeGreaterThan(choice.titleBox.bottom)
  }
  expect(Math.abs(choice.buttons[1]!.right - (choice.box.right - 13))).toBeLessThanOrEqual(1)
  expect(choice.close).not.toBeNull()
  // Loading toasts have no close button and keep the card's own right padding.
  expect(byTitle(toasts, 'Cloning').close).toBeNull()
})

test('in dark theme a cancel button keeps the toast secondary fill, not sonner white', async ({
  page
}) => {
  await openFixture(page, 'compactKinds', 800, 'dark')
  const fills = await page.locator('[data-sonner-toast] [data-cancel]').evaluate((cancel) => {
    // A probe painted with the toaster's secondary fill, inside the same toast.
    const probe = document.createElement('span')
    probe.style.background = 'var(--secondary)'
    cancel.parentElement!.append(probe)
    const expected = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { actual: getComputedStyle(cancel).backgroundColor, expected }
  })
  expect(fills.actual).toBe(fills.expected)
})
