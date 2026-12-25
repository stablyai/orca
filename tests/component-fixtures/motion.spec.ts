import { test, expect, type Page } from '@playwright/test'

const ACTIVITY_FIXTURE = 'motion/motion-activity-bar'
const DRAG_FIXTURE = 'motion/motion-activity-bar-drag'
const SETTINGS_FIXTURE = 'settings/appearance/PluginMotionPresetSetting'

type Rect = { x: number; y: number; width: number; height: number }

type AnimationEvidence = {
  target: string
  duration: number | string | undefined
  easing: string | undefined
  keyframes: { transform?: string; width?: string; height?: string; opacity?: number | string }[]
}

type ButtonSnapshot = {
  id: string
  x: number
  y: number
  width: number
  height: number
  text: string
  className: string
  hasIcon: boolean
}

type IndicatorSnapshot = {
  x: number
  y: number
  width: number
  height: number
  display: string
  backgroundColor: string
  borderRadius: string
  boxShadow: string
}

type Evidence = {
  clickedId?: string
  during?: {
    animations: AnimationEvidence[]
    indicator: IndicatorSnapshot | null
    anchor: Rect | null
  }
  mid?: { animations: AnimationEvidence[]; indicator: IndicatorSnapshot | null }
  second?: { animations: AnimationEvidence[]; indicator: IndicatorSnapshot | null }
  indicator?: IndicatorSnapshot | null
  anchor?: Rect | null
  before?: ButtonSnapshot[]
  after?: ButtonSnapshot[]
  beforeResize?: { indicator: IndicatorSnapshot | null; anchor: Rect | null }
  activeClassName?: string
  activeText?: string
  activeHasIcon?: boolean
  fleetMonitorTitle?: string
}

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Global augmentation must merge with the DOM Window interface.
  interface Window {
    __motionEvidence?: Evidence
    __orcaComponentFixtureHost?: {
      render: (id: string, theme: 'dark' | 'light') => Promise<void>
      list: () => Promise<{ id: string; file: string }[]>
    }
  }
}

async function renderFixture(page: Page, parameterizedId: string): Promise<Evidence> {
  await page.goto('/fixtures.html?worker=1')
  await page.waitForFunction(() => Boolean(window.__orcaComponentFixtureHost))
  await page.evaluate(async (id) => {
    delete window.__motionEvidence
    await window.__orcaComponentFixtureHost?.render(id, 'dark')
  }, parameterizedId)
  await page.waitForFunction(() =>
    ['ready', 'error'].includes(document.documentElement.dataset.fixtureState ?? '')
  )
  const error = await page.evaluate(() => document.documentElement.dataset.fixtureError ?? null)
  if (error) {
    throw new Error(error)
  }
  return page.evaluate(() => window.__motionEvidence ?? {})
}

function expectSameRects(
  before: ButtonSnapshot[] | undefined,
  after: ButtonSnapshot[] | undefined
) {
  expect(before?.length).toBeGreaterThan(0)
  expect(after?.length).toBe(before?.length)
  for (const [index, beforeButton] of (before ?? []).entries()) {
    const afterButton = after?.[index]
    expect(afterButton?.id).toBe(beforeButton.id)
    expect(afterButton?.text).toBe(beforeButton.text)
    expect(afterButton?.hasIcon).toBe(beforeButton.hasIcon)
    expect(Math.abs((afterButton?.x ?? 0) - beforeButton.x)).toBeLessThan(0.6)
    expect(Math.abs((afterButton?.y ?? 0) - beforeButton.y)).toBeLessThan(0.6)
    expect(Math.abs((afterButton?.width ?? 0) - beforeButton.width)).toBeLessThan(0.6)
    expect(Math.abs((afterButton?.height ?? 0) - beforeButton.height)).toBeLessThan(0.6)
  }
}

function expectIndicatorOnAnchor(evidence: Evidence) {
  const indicator = evidence.indicator
  const anchor = evidence.anchor
  expect(indicator).not.toBeNull()
  expect(anchor).not.toBeNull()
  if (!indicator || !anchor) {
    return
  }
  expect(Math.abs(indicator.x - anchor.x)).toBeLessThan(1.5)
  expect(Math.abs(indicator.y - anchor.y)).toBeLessThan(1.5)
  expect(Math.abs(indicator.width - anchor.width)).toBeLessThan(1.5)
  expect(Math.abs(indicator.height - anchor.height)).toBeLessThan(1.5)
}

function scaleXValues(animations: AnimationEvidence[]): number[] {
  return animations
    .filter((animation) => animation.target === 'indicator')
    .flatMap((animation) => animation.keyframes)
    .flatMap((frame) => frame.transform ?? '')
    .flatMap((transform) =>
      [...transform.matchAll(/scaleX\(([\d.]+)\)/g)].map((match) => Number(match[1]))
    )
    .filter((value) => Number.isFinite(value))
}

type BarLayoutState = {
  buttons: { id: string; text: string; width: number; height: number; hasIcon: boolean }[]
  indicatorRect: Rect | null
  anchorRect: Rect | null
  overflowTrigger: boolean
}

async function readBarLayout(page: Page): Promise<BarLayoutState> {
  return page.evaluate(() => {
    const rectOf = (element: Element | null): Rect | null => {
      if (!element) {
        return null
      }
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    }
    return {
      buttons: [...document.querySelectorAll<HTMLButtonElement>('[data-activity-item-id]')].map(
        (button) => {
          const rect = button.getBoundingClientRect()
          return {
            id: button.dataset.activityItemId ?? '',
            text: button.textContent ?? '',
            width: rect.width,
            height: rect.height,
            hasIcon: button.querySelector('svg') !== null
          }
        }
      ),
      indicatorRect: rectOf(document.querySelector('[data-motion-indicator]')),
      anchorRect: rectOf(document.querySelector('[data-motion-anchor]')),
      overflowTrigger: document.querySelector('[data-activity-overflow-trigger]') !== null
    }
  })
}

function roundedButtons(state: BarLayoutState) {
  return state.buttons
    .map((button) => ({
      id: button.id,
      text: button.text,
      width: Math.round(button.width * 10) / 10,
      height: Math.round(button.height * 10) / 10,
      hasIcon: button.hasIcon
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

function expectBarIndicatorOnAnchor(state: BarLayoutState) {
  expect(state.indicatorRect).not.toBeNull()
  expect(state.anchorRect).not.toBeNull()
  const indicator = state.indicatorRect
  const anchor = state.anchorRect
  if (!indicator || !anchor) {
    return
  }
  expect(Math.abs(indicator.x - anchor.x)).toBeLessThan(1.5)
  expect(Math.abs(indicator.y - anchor.y)).toBeLessThan(1.5)
  expect(Math.abs(indicator.width - anchor.width)).toBeLessThan(1.5)
  expect(Math.abs(indicator.height - anchor.height)).toBeLessThan(1.5)
}

test.describe('component fixtures: motion', () => {
  test('default switch keeps official pills with no shared indicator or animation', async ({
    page
  }) => {
    const evidence = await renderFixture(page, `${ACTIVITY_FIXTURE}:motionDefaultSwitch`)
    expect(evidence.during?.animations).toEqual([])
    expect(evidence.indicator).toBeNull()
    expect(evidence.activeClassName).toContain('bg-pill-active-bg')
    expectSameRects(evidence.before, evidence.after)
  })

  test('narrow width restores the compact labeled-tab fallback with no motion layout change', async ({
    page
  }) => {
    await renderFixture(page, `${ACTIVITY_FIXTURE}:narrowDefaultCompact`)
    const base1 = await readBarLayout(page)
    const active1 = base1.buttons.find((button) => button.id === 'bot-connectors')
    const closedActivity = base1.buttons.find((button) => button.id === 'bot-activity')
    const closedFiles = base1.buttons.find((button) => button.id === 'explorer')
    expect(active1?.text).toContain('Connectors')
    expect(active1?.hasIcon).toBe(true)
    expect(active1?.width).toBeGreaterThan(60)
    expect(closedActivity?.text).toBe('')
    expect(closedActivity?.hasIcon).toBe(true)
    expect(closedActivity?.width).toBeCloseTo(28, 1)
    expect(closedFiles?.text).toBe('')
    expect(closedFiles?.hasIcon).toBe(true)
    expect(closedFiles?.width).toBeCloseTo(28, 1)
    expect(base1.indicatorRect).toBeNull()
    expect(base1.overflowTrigger).toBe(false)

    await page.locator('[data-activity-item-id="bot-activity"]').click()
    await expect
      .poll(
        async () =>
          (await readBarLayout(page)).buttons.find((button) => button.id === 'bot-activity')
            ?.text ?? ''
      )
      .toContain('Activity')
    const base2 = await readBarLayout(page)
    expect(base2.buttons.find((button) => button.id === 'bot-activity')?.width).toBeGreaterThan(60)
    expect(base2.buttons.find((button) => button.id === 'bot-connectors')?.text).toBe('')
    expect(base2.buttons.find((button) => button.id === 'bot-connectors')?.width).toBeCloseTo(28, 1)

    await renderFixture(page, `${ACTIVITY_FIXTURE}:narrowMagneticCompact`)
    const motion1 = await readBarLayout(page)
    expect(roundedButtons(motion1)).toEqual(roundedButtons(base1))
    expectBarIndicatorOnAnchor(motion1)

    await page.locator('[data-activity-item-id="bot-activity"]').click()
    await expect
      .poll(async () => (await readBarLayout(page)).anchorRect?.width ?? 0)
      .toBeGreaterThan(60)
    const motion2 = await readBarLayout(page)
    expect(roundedButtons(motion2)).toEqual(roundedButtons(base2))
    expectBarIndicatorOnAnchor(motion2)

    await renderFixture(page, `${ACTIVITY_FIXTURE}:narrowOverflowCompact`)
    const overflow = await readBarLayout(page)
    expect(overflow.overflowTrigger).toBe(true)
    expect(overflow.buttons.length).toBeLessThan(3)
    expect(overflow.buttons.find((button) => button.id === 'bot-connectors')?.text).toContain(
      'Connectors'
    )
  })

  test.describe('slide-magnetic preset', () => {
    test.use({ reducedMotion: 'no-preference' })

    test('slides with magnetic stretch and keeps button geometry fixed', async ({ page }) => {
      const evidence = await renderFixture(page, `${ACTIVITY_FIXTURE}:chatSegmentsMagneticSwitch`)
      expect(evidence.during?.animations.length).toBeGreaterThanOrEqual(1)
      const indicatorAnimations = (evidence.during?.animations ?? []).filter(
        (animation) => animation.target === 'indicator'
      )
      expect(indicatorAnimations.length).toBe(1)
      const animation = indicatorAnimations[0]
      expect(animation?.duration).toBe(320)
      expect(animation?.easing).toBe('cubic-bezier(0.22, 1, 0.36, 1)')
      const scales = scaleXValues(evidence.during?.animations ?? [])
      expect(scales.length).toBeGreaterThanOrEqual(4)
      expect(Math.max(...scales)).toBeCloseTo(1.09, 2)
      expect(Math.min(...scales.filter((scale) => scale > 1))).toBeCloseTo(1.05, 2)
      expect(Math.max(...scales)).toBeLessThanOrEqual(1.09 + 0.001)
      const frames = animation?.keyframes ?? []
      expect(frames.every((frame) => typeof frame.width === 'string')).toBe(true)
      expect(frames.every((frame) => typeof frame.height === 'string')).toBe(true)
      expect(Number(frames[0]?.opacity)).toBeCloseTo(0.55, 2)
      expect(Number(frames.at(-1)?.opacity)).toBeCloseTo(1, 2)
      expectIndicatorOnAnchor(evidence)
      expect(evidence.indicator?.borderRadius).toBe('6px')
      expect(evidence.indicator?.boxShadow).toContain('inset')
      expect(evidence.indicator?.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
      expect(evidence.activeClassName).not.toContain('bg-pill-active-bg')
      expectSameRects(evidence.before, evidence.after)
      expect(evidence.activeText).toContain('Connectors')
    })

    test('icon-only activity bar switches with the same preset', async ({ page }) => {
      const evidence = await renderFixture(
        page,
        `${ACTIVITY_FIXTURE}:repoActivityBarMagneticSwitch`
      )
      expect(evidence.during?.animations.length).toBeGreaterThanOrEqual(1)
      expectIndicatorOnAnchor(evidence)
      expectSameRects(evidence.before, evidence.after)
    })

    test('keeps the Fleet Monitor plugin panel as an icon plus label', async ({ page }) => {
      const evidence = await renderFixture(
        page,
        `${ACTIVITY_FIXTURE}:chatSegmentsMagneticFleetMonitor`
      )
      expect(evidence.activeText).toContain('Fleet Monitor')
      expect(evidence.activeHasIcon).toBe(true)
      expect(evidence.fleetMonitorTitle).toContain('Fleet Monitor')
      expectIndicatorOnAnchor(evidence)
      expectSameRects(evidence.before, evidence.after)
    })

    test('rapid switches keep one indicator animation and settle on the last tab', async ({
      page
    }) => {
      const evidence = await renderFixture(
        page,
        `${ACTIVITY_FIXTURE}:chatSegmentsMagneticRapidSwitch`
      )
      expect(evidence.mid?.animations.length).toBe(1)
      expect(evidence.second?.animations.length).toBe(1)
      const secondScales = scaleXValues(evidence.second?.animations ?? [])
      expect(secondScales.some((scale) => scale > 1)).toBe(true)
      expectIndicatorOnAnchor(evidence)
      expectSameRects(evidence.before, evidence.after)
    })

    test('re-measures the indicator after a layout resize', async ({ page }) => {
      const evidence = await renderFixture(page, `${ACTIVITY_FIXTURE}:chatSegmentsMagneticResize`)
      expect(evidence.beforeResize?.anchor).not.toBeNull()
      expect(evidence.anchor?.x).not.toBeCloseTo(evidence.beforeResize?.anchor?.x ?? 0, 2)
      expectIndicatorOnAnchor(evidence)
    })

    test('press feedback triggers and drag keeps the dnd-kit translate', async ({ page }) => {
      await renderFixture(page, `${DRAG_FIXTURE}:chatSegmentsMagneticDragPress`)
      const button = page.locator('[data-activity-item-id="bot-activity"]')
      const box = await button.boundingBox()
      expect(box).not.toBeNull()
      if (!box) {
        return
      }
      const readState = (): Promise<{
        inlineTransform: string
        computedTransform: string
        translateX: number
        scaleX: number
        width: number
        text: string
        pressTransforms: string[]
      } | null> =>
        page.evaluate(() => {
          const element = document.querySelector<HTMLButtonElement>(
            '[data-activity-item-id="bot-activity"]'
          )
          if (!element) {
            return null
          }
          const rect = element.getBoundingClientRect()
          const style = window.getComputedStyle(element)
          let matrix: DOMMatrixReadOnly | null = null
          try {
            matrix =
              style.transform && style.transform !== 'none'
                ? new DOMMatrixReadOnly(style.transform)
                : null
          } catch {
            matrix = null
          }
          const pressTransforms = document.getAnimations().flatMap((animation) => {
            const effect = animation.effect
            if (!(effect instanceof KeyframeEffect) || effect.target !== element) {
              return []
            }
            return effect
              .getKeyframes()
              .map((frame) => (typeof frame.transform === 'string' ? frame.transform : ''))
              .filter((transform) => transform.includes('scale'))
          })
          return {
            inlineTransform: element.style.transform,
            computedTransform: style.transform,
            translateX: matrix ? matrix.e : 0,
            scaleX: matrix ? matrix.a : 1,
            width: rect.width,
            text: element.textContent ?? '',
            pressTransforms
          }
        })

      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await expect
        .poll(async () =>
          (await readState())?.pressTransforms.some((transform) =>
            transform.includes('scale(0.97)')
          )
        )
        .toBe(true)
      await page.mouse.move(cx + 45, cy, { steps: 6 })
      await expect
        .poll(async () => Math.abs((await readState())?.translateX ?? 0))
        .toBeGreaterThan(10)
      const state = await readState()
      expect(state?.inlineTransform).toMatch(/translate3d\(/)
      expect(state?.computedTransform).not.toBe('none')
      expect(Math.abs(state?.translateX ?? 0)).toBeGreaterThan(10)
      expect(Math.abs((state?.width ?? 0) - box.width)).toBeLessThan(1)
      expect(state?.text).toContain('Activity')
      await expect.poll(async () => (await readState())?.pressTransforms.length ?? -1).toBe(0)
      await page.mouse.up()
    })
  })

  test('falls back when the selected preset is unavailable or has an unknown effect kind', async ({
    page
  }) => {
    const unavailable = await renderFixture(
      page,
      `${ACTIVITY_FIXTURE}:chatSegmentsMagneticUnavailableFallback`
    )
    expect(unavailable.during?.animations).toEqual([])
    expect(unavailable.indicator).toBeNull()
    expect(unavailable.activeClassName).toContain('bg-pill-active-bg')
    expectSameRects(unavailable.before, unavailable.after)

    const unknown = await renderFixture(
      page,
      `${ACTIVITY_FIXTURE}:chatSegmentsUnknownEffectFallback`
    )
    expect(unknown.during?.animations).toEqual([])
    expect(unknown.indicator).toBeNull()
    expect(unknown.activeClassName).toContain('bg-pill-active-bg')
    expectSameRects(unknown.before, unknown.after)
  })

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' })

    test('places the indicator instantly with no slide or stretch animation', async ({ page }) => {
      const evidence = await renderFixture(page, `${ACTIVITY_FIXTURE}:chatSegmentsMagneticSwitch`)
      expect(evidence.during?.animations).toEqual([])
      expectIndicatorOnAnchor(evidence)
      expectSameRects(evidence.before, evidence.after)
    })
  })

  test('settings lists each target with its plugin preset and saves the choice', async ({
    page
  }) => {
    await renderFixture(page, `${SETTINGS_FIXTURE}:motionSettingAvailable`)
    await page.getByRole('combobox', { name: 'Right sidebar activity bar' }).click()
    await page.getByRole('option', { name: /Magnetic slide/ }).click()
    const selection = await page
      .locator('[data-motion-selection]')
      .getAttribute('data-motion-selection')
    expect(selection).toContain('plugin:local.magnetic-motion/magnetic-slide')
    await expect(page.getByRole('combobox', { name: 'Right sidebar activity bar' })).toContainText(
      'Magnetic slide'
    )
    await expect(page.locator('[data-settings-row]')).toHaveCount(4)

    await renderFixture(page, `${SETTINGS_FIXTURE}:motionSettingNoPresets`)
    await expect(page.locator('[data-settings-row]')).toHaveCount(0)

    await renderFixture(page, `${SETTINGS_FIXTURE}:motionSettingUnavailable`)
    await expect(page.locator('[data-settings-row]')).toHaveCount(2)
    await expect(page.getByText('The selected preset is unavailable')).toBeVisible()
  })
})
