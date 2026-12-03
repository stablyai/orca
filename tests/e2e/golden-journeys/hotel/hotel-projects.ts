// Many real projects for Hotel E2E: folder projects added through the app's own Add Project IPC,
// each with a real (unmounted) terminal tab created by the store. Synthetic status rows are then
// put on those tabs through the store's own setAgentStatus, as the synthetic crowd does.
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'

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
