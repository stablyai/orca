// Many real projects for Hotel E2E: folder projects added through the app's own Add Project IPC,
// each with a real (unmounted) terminal tab created by the store. Synthetic status rows are then
// put on those tabs through the store's own setAgentStatus, as the synthetic crowd does.
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'

declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    /** Name → canvas pixels kept by keepCanvasPicture in this renderer. */
    __hotelPictures?: Record<string, Uint8ClampedArray>
  }
}

export type HotelProject = { name: string; repoId: string; worktreeId: string; tabId: string }

/** Add each folder as a project and give its workspace one terminal tab, left in the background. */
export async function addFolderProjects(
  page: Page,
  parent: string,
  names: readonly string[]
): Promise<HotelProject[]> {
  const projects: HotelProject[] = []
  for (const name of names) {
    const folder = path.join(parent, name)
    mkdirSync(folder, { recursive: true })
    const repoId = await page.evaluate(async (folderPath) => {
      const result = await window.api.repos.add({ path: folderPath, kind: 'folder' })
      if ('error' in result) {
        throw new Error(result.error)
      }
      return result.repo.id
    }, folder)
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const state = window.__store!.getState()
            await state.fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
            await state.fetchWorktrees(id)
            return window.__store!.getState().worktreesByRepo[id]?.[0]?.id ?? ''
          }, repoId),
        { timeout: 30_000, message: `folder project ${name} has no workspace` }
      )
      .not.toBe('')
    const worktreeId = await page.evaluate(
      (id) => window.__store!.getState().worktreesByRepo[id]![0]!.id,
      repoId
    )
    const tabId = await page.evaluate(
      (id) =>
        window.__store!.getState().createTab(id, undefined, undefined, { activate: false }).id,
      worktreeId
    )
    projects.push({ name, repoId, worktreeId, tabId })
  }
  return projects
}

/** Put `count` working residents named "<project> agent N" on the project's tab. */
export async function seedProjectResidents(
  page: Page,
  project: HotelProject,
  count: number,
  state: 'working' | 'done' | 'waiting' = 'working'
): Promise<void> {
  await page.evaluate(
    ({ project, count, state: rowState }) => {
      const state = window.__store!.getState()
      const now = Date.now()
      for (let i = 0; i < count; i += 1) {
        const leaf = `00000000-0000-4000-8000-${(i + 1).toString(16).padStart(12, '0')}`
        const name = `${project.name} agent ${i + 1}`
        state.setAgentStatus(
          `${project.tabId}:${leaf}`,
          {
            prompt: '',
            agentType: 'claude',
            state: rowState,
            orchestration: {
              taskId: `task-${project.name}-${i}`,
              dispatchId: `d-${project.name}-${i}`,
              displayName: name,
              taskTitle: `Work in ${project.name}`
            }
          },
          name,
          {
            updatedAt: now,
            evidenceObservedAt: now,
            stateStartedAt: now,
            allowOlderTimestamp: true
          },
          { worktreeId: project.worktreeId, tabId: project.tabId },
          {}
        )
      }
    },
    { project, count, state }
  )
}

/** Idle residents drawn at an amenity seat, strolling at their own station, or walking, per frame. */
export async function idlePlacements(
  page: Page
): Promise<{ amenity: number; stroll: number; walking: number }> {
  const [amenity, stroll, walking] = await page.evaluate(() =>
    (
      document.querySelector<HTMLElement>('[data-hotel-office-canvas-wrap]')?.dataset
        .hotelIdlePlacements ?? '-1 -1 -1'
    )
      .split(' ')
      .map(Number)
  )
  return { amenity: amenity ?? -1, stroll: stroll ?? -1, walking: walking ?? -1 }
}

/** Residents drawn inside the office's visible view, as the canvas reports each frame. */
export async function residentsInView(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number(
      document.querySelector<HTMLElement>('[data-hotel-office-canvas-wrap]')?.dataset.hotelInView ??
        '-1'
    )
  )
}

export type HotelFrameObservation = {
  milliseconds: number
  frames: number
  p50: number
  p95: number
  max: number
  longTasks: number
  longestTask: number
}

/**
 * Animation frame intervals and main-thread long tasks over a window, in the hidden renderer that
 * the screencast keeps painting. A responsiveness observation, not a display vsync measurement.
 */
export async function observeFrames(
  page: Page,
  milliseconds: number
): Promise<HotelFrameObservation> {
  return page.evaluate(async (span) => {
    const intervals: number[] = []
    const longTasks: number[] = []
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks.push(entry.duration)
      }
    })
    observer.observe({ type: 'longtask', buffered: false })
    await new Promise<void>((resolve) => {
      let last = performance.now()
      const start = last
      const step = (at: number): void => {
        intervals.push(at - last)
        last = at
        if (at - start < span) {
          requestAnimationFrame(step)
        } else {
          resolve()
        }
      }
      requestAnimationFrame(step)
    })
    observer.disconnect()
    const sorted = [...intervals].sort((a, b) => a - b)
    const at = (share: number): number =>
      Math.round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? -1)
    return {
      milliseconds: span,
      frames: intervals.length,
      p50: at(0.5),
      p95: at(0.95),
      max: Math.round(sorted.at(-1) ?? -1),
      longTasks: longTasks.length,
      longestTask: Math.round(Math.max(0, ...longTasks))
    }
  }, milliseconds)
}

/** The office canvas's own pixels at every frame drawn for `milliseconds`: how many frames passed and
 *  how many distinct pictures they held (a checksum of each frame's pixels). */
export async function canvasPicturesAcross(
  page: Page,
  milliseconds: number
): Promise<{ frames: number; distinct: number }> {
  return page.evaluate(async (span) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-hotel] [data-hotel-office-canvas]'
    )
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) {
      throw new Error('The Hotel office canvas is missing')
    }
    const pictures = new Set<string>()
    let frames = 0
    const sample = (): void => {
      const pixels = new Uint32Array(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer
      )
      let a = 0
      let b = 0
      for (let i = 0; i < pixels.length; i += 1) {
        a = (a + pixels[i]!) >>> 0
        b = (b * 31 + pixels[i]!) >>> 0
      }
      pictures.add(`${a}:${b}`)
      frames += 1
    }
    await new Promise<void>((resolve) => {
      const start = performance.now()
      const step = (at: number): void => {
        sample()
        if (at - start < span) {
          requestAnimationFrame(step)
        } else {
          resolve()
        }
      }
      requestAnimationFrame(step)
    })
    return { frames, distinct: pictures.size }
  }, milliseconds)
}

/** Keep the office canvas's pixels in the page under `name`, for canvasPixelsChanged, once two
 *  frames have passed so the picture reflects what was just changed. */
export async function keepCanvasPicture(page: Page, name: string): Promise<void> {
  await page.evaluate(async (key) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-hotel] [data-hotel-office-canvas]'
    )
    const data = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
    if (!data) {
      throw new Error('The Hotel office canvas is missing')
    }
    const kept = window.__hotelPictures ?? {}
    kept[key] = data
    window.__hotelPictures = kept
  }, name)
}

/** Pixels that, against the kept `base` picture, changed in every picture of `changedIn` and in
 *  none of `unchangedIn`. */
export async function canvasPixelsChanged(
  page: Page,
  base: string,
  changedIn: readonly string[],
  unchangedIn: readonly string[] = []
): Promise<number> {
  return page.evaluate(
    ({ base, changedIn, unchangedIn }) => {
      const kept = window.__hotelPictures
      const p0 = kept?.[base]
      if (!kept || !p0) {
        throw new Error(`No kept Hotel picture named ${base}`)
      }
      const differs = (p: Uint8ClampedArray, i: number): boolean =>
        p[i] !== p0[i] || p[i + 1] !== p0[i + 1] || p[i + 2] !== p0[i + 2] || p[i + 3] !== p0[i + 3]
      let count = 0
      for (let i = 0; i < p0.length; i += 4) {
        if (
          changedIn.every((name) => differs(kept[name]!, i)) &&
          !unchangedIn.some((name) => differs(kept[name]!, i))
        ) {
          count += 1
        }
      }
      return count
    },
    { base, changedIn, unchangedIn }
  )
}
