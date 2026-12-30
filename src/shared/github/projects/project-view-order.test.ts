import { describe, expect, it } from 'vitest'
import { CLIENT_READABLE_SETTINGS } from '../../rpc-contract/client-ui/client-readable-setting-declarations'
import {
  GitHubProjectSettings as GitHubProjectSettingsSchema,
  SettingsUpdate
} from '../../rpc-contract/client-ui/client-settings-params'
import type { GitHubProjectSettings, GitHubProjectViewSummary } from './project-types'
import {
  MAX_PROJECT_VIEW_ORDER_ID_LENGTH,
  MAX_PROJECT_VIEW_ORDER_KEY_LENGTH,
  MAX_PROJECT_VIEW_ORDER_PROJECTS,
  MAX_PROJECT_VIEW_ORDER_VIEWS,
  hasCustomProjectViewOrder,
  moveProjectViewIdByOffset,
  normalizeGitHubProjectSettings,
  normalizeProjectViewOrderByProject,
  orderProjectViews,
  reorderProjectViewIds,
  sameProjectViewOrderRecord,
  withProjectViewOrderUpdate
} from './project-view-order'

function makeView(number: number, id = `PVTV_${number}`): GitHubProjectViewSummary {
  return {
    id,
    number,
    name: `View ${number}`,
    layout: 'TABLE_LAYOUT'
  }
}

const ROADMAP_API_VIEWS: readonly GitHubProjectViewSummary[] = [
  makeView(1),
  makeView(3),
  makeView(5),
  makeView(12),
  makeView(21)
]

describe('orderProjectViews', () => {
  it('applies saved view order to GitHub API views (issue #94019 roadmap example)', () => {
    const ordered = orderProjectViews(ROADMAP_API_VIEWS, [
      'PVTV_1',
      'PVTV_3',
      'PVTV_12',
      'PVTV_5',
      'PVTV_21'
    ])
    expect(ordered.map((view) => view.number)).toEqual([1, 3, 12, 5, 21])
  })

  it('appends newly created views at the end in GitHub API order', () => {
    const withNewViews = [...ROADMAP_API_VIEWS, makeView(22), makeView(30)]
    const ordered = orderProjectViews(withNewViews, ['PVTV_12', 'PVTV_3'])
    expect(ordered.map((view) => view.number)).toEqual([12, 3, 1, 5, 21, 22, 30])
  })

  it('skips saved view IDs that no longer exist without errors or gaps', () => {
    const ordered = orderProjectViews(ROADMAP_API_VIEWS, [
      'PVTV_deleted_1',
      'PVTV_21',
      'PVTV_deleted_2',
      'PVTV_5'
    ])
    expect(ordered.map((view) => view.number)).toEqual([21, 5, 1, 3, 12])
  })

  it('ignores duplicate saved view IDs so first occurrence wins', () => {
    const ordered = orderProjectViews(ROADMAP_API_VIEWS, [
      'PVTV_12',
      'PVTV_3',
      'PVTV_12',
      'PVTV_5',
      'PVTV_3'
    ])
    expect(ordered.map((view) => view.number)).toEqual([12, 3, 5, 1, 21])
  })

  it('preserves GitHub API order unchanged when saved order is empty or undefined', () => {
    expect(orderProjectViews(ROADMAP_API_VIEWS, undefined).map((view) => view.number)).toEqual([
      1, 3, 5, 12, 21
    ])
    expect(orderProjectViews(ROADMAP_API_VIEWS, []).map((view) => view.number)).toEqual([
      1, 3, 5, 12, 21
    ])
    expect(orderProjectViews([makeView(1)], ['PVTV_1']).map((view) => view.number)).toEqual([1])
    expect(orderProjectViews([], ['PVTV_1'])).toEqual([])
  })
})

describe('hasCustomProjectViewOrder', () => {
  it('returns false when saved order is absent, empty, single-view, or resolves to GitHub API order', () => {
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, undefined)).toBe(false)
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, [])).toBe(false)
    expect(hasCustomProjectViewOrder([makeView(1)], ['PVTV_1'])).toBe(false)
    expect(
      hasCustomProjectViewOrder(ROADMAP_API_VIEWS, [
        'PVTV_1',
        'PVTV_3',
        'PVTV_5',
        'PVTV_12',
        'PVTV_21'
      ])
    ).toBe(false)
    // Stale deleted IDs that leave the remaining views in exact API order do not count as custom.
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, ['PVTV_deleted', 'PVTV_1', 'PVTV_3'])).toBe(
      false
    )
  })

  it('returns true only when the applied order actually differs from GitHub API order', () => {
    expect(
      hasCustomProjectViewOrder(ROADMAP_API_VIEWS, [
        'PVTV_1',
        'PVTV_3',
        'PVTV_12',
        'PVTV_5',
        'PVTV_21'
      ])
    ).toBe(true)
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, ['PVTV_21'])).toBe(true)
  })
})

describe('reorderProjectViewIds and moveProjectViewIdByOffset', () => {
  const ids = ['PVTV_1', 'PVTV_3', 'PVTV_5', 'PVTV_12', 'PVTV_21']

  it('moves tabs forward, backward, to start, and to end', () => {
    expect(reorderProjectViewIds(ids, 'PVTV_1', 'PVTV_5', 'after')).toEqual([
      'PVTV_3',
      'PVTV_5',
      'PVTV_1',
      'PVTV_12',
      'PVTV_21'
    ])
    expect(reorderProjectViewIds(ids, 'PVTV_1', 'PVTV_12', 'before')).toEqual([
      'PVTV_3',
      'PVTV_5',
      'PVTV_1',
      'PVTV_12',
      'PVTV_21'
    ])
    expect(reorderProjectViewIds(ids, 'PVTV_12', 'PVTV_5', 'before')).toEqual([
      'PVTV_1',
      'PVTV_3',
      'PVTV_12',
      'PVTV_5',
      'PVTV_21'
    ])
    expect(reorderProjectViewIds(ids, 'PVTV_21', 'PVTV_1', 'before')).toEqual([
      'PVTV_21',
      'PVTV_1',
      'PVTV_3',
      'PVTV_5',
      'PVTV_12'
    ])
    expect(reorderProjectViewIds(ids, 'PVTV_1', 'PVTV_21', 'after')).toEqual([
      'PVTV_3',
      'PVTV_5',
      'PVTV_12',
      'PVTV_21',
      'PVTV_1'
    ])
  })

  it('treats self-drops, same-slot drops, and unknown IDs as no-ops', () => {
    expect(reorderProjectViewIds(ids, 'PVTV_5', 'PVTV_5', 'before')).toEqual(ids)
    expect(reorderProjectViewIds(ids, 'PVTV_5', 'PVTV_5', 'after')).toEqual(ids)
    expect(reorderProjectViewIds(ids, 'PVTV_3', 'PVTV_1', 'after')).toEqual(ids)
    expect(reorderProjectViewIds(ids, 'PVTV_3', 'PVTV_5', 'before')).toEqual(ids)
    expect(reorderProjectViewIds(ids, 'PVTV_missing', 'PVTV_5', 'before')).toEqual(ids)
    expect(reorderProjectViewIds(ids, 'PVTV_5', 'PVTV_missing', 'after')).toEqual(ids)
  })

  it('detects when dragging a tab back restores GitHub API order', () => {
    const custom = reorderProjectViewIds(ids, 'PVTV_12', 'PVTV_5', 'before')
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, custom)).toBe(true)

    const restored = reorderProjectViewIds(custom, 'PVTV_12', 'PVTV_5', 'after')
    expect(restored).toEqual(ids)
    expect(hasCustomProjectViewOrder(ROADMAP_API_VIEWS, restored)).toBe(false)
  })

  it('moves adjacent tabs by offset and ignores boundary moves', () => {
    expect(moveProjectViewIdByOffset(ids, 'PVTV_1', -1)).toEqual(ids)
    expect(moveProjectViewIdByOffset(ids, 'PVTV_21', 1)).toEqual(ids)
    expect(moveProjectViewIdByOffset(ids, 'PVTV_12', -1)).toEqual([
      'PVTV_1',
      'PVTV_3',
      'PVTV_12',
      'PVTV_5',
      'PVTV_21'
    ])
    expect(moveProjectViewIdByOffset(ids, 'PVTV_3', 1)).toEqual([
      'PVTV_1',
      'PVTV_5',
      'PVTV_3',
      'PVTV_12',
      'PVTV_21'
    ])
  })
})

describe('project view order settings persistence and schema validation', () => {
  const projectA = 'organization:github:4247'
  const projectB = 'ghe.example.com:organization:acme:9'

  it('updates and clears one project order without disturbing other projects', () => {
    const initial = { [projectB]: ['PVTV_b2', 'PVTV_b1'] }
    const updated = withProjectViewOrderUpdate(
      initial,
      projectA,
      ['PVTV_1', 'PVTV_3', 'PVTV_12', 'PVTV_5', 'PVTV_21'],
      ROADMAP_API_VIEWS
    )
    expect(updated).toEqual({
      [projectB]: ['PVTV_b2', 'PVTV_b1'],
      [projectA]: ['PVTV_1', 'PVTV_3', 'PVTV_12', 'PVTV_5', 'PVTV_21']
    })

    // Dragging back into exact GitHub API order removes projectA automatically.
    const draggedBack = withProjectViewOrderUpdate(
      updated,
      projectA,
      ['PVTV_1', 'PVTV_3', 'PVTV_5', 'PVTV_12', 'PVTV_21'],
      ROADMAP_API_VIEWS
    )
    expect(draggedBack).toEqual({ [projectB]: ['PVTV_b2', 'PVTV_b1'] })

    // Explicit reset clears projectA while preserving projectB.
    const reset = withProjectViewOrderUpdate(updated, projectA, null, ROADMAP_API_VIEWS)
    expect(reset).toEqual({ [projectB]: ['PVTV_b2', 'PVTV_b1'] })
    expect(sameProjectViewOrderRecord(draggedBack, reset)).toBe(true)
  })

  it('sanitizes persisted viewOrderByProject values and preserves legacy fallback when omitted', () => {
    const dirty: Record<string, unknown> = {
      '': ['PVTV_1'],
      '   ': ['PVTV_1'],
      constructor: ['PVTV_1'],
      prototype: ['PVTV_1'],
      [projectA]: ['', '  ', 42, 'PVTV_12', 'PVTV_5', 'PVTV_12'],
      [projectB]: ['', '   ']
    }
    expect(normalizeProjectViewOrderByProject(dirty)).toEqual({
      [projectA]: ['PVTV_12', 'PVTV_5']
    })

    const legacy: GitHubProjectSettings = {
      pinned: [],
      recent: [],
      lastViewByProject: { [projectA]: { viewId: 'PVTV_1' } },
      activeProject: null
    }
    expect(normalizeGitHubProjectSettings(legacy).viewOrderByProject).toEqual({})
    expect(
      normalizeGitHubProjectSettings(legacy, {
        fallbackViewOrderByProject: { [projectA]: ['PVTV_12', 'PVTV_5'] }
      }).viewOrderByProject
    ).toEqual({ [projectA]: ['PVTV_12', 'PVTV_5'] })
    expect(CLIENT_READABLE_SETTINGS.githubProjects.read(legacy)?.viewOrderByProject).toEqual({})
  })

  it('round-trips valid SettingsUpdate payloads and rejects invalid or over-limit entries', () => {
    const legacyParsed = SettingsUpdate.parse({
      githubProjects: {
        pinned: [],
        recent: [],
        lastViewByProject: { [projectA]: { viewId: 'PVTV_1' } },
        activeProject: null
      }
    })
    expect(legacyParsed.githubProjects?.viewOrderByProject).toBeUndefined()

    const customParsed = SettingsUpdate.parse({
      githubProjects: {
        pinned: [],
        recent: [],
        lastViewByProject: {},
        viewOrderByProject: {
          [projectA]: ['PVTV_12', 'PVTV_5', 'PVTV_12'],
          [projectB]: []
        },
        activeProject: null
      }
    })
    expect(customParsed.githubProjects?.viewOrderByProject).toEqual({
      [projectA]: ['PVTV_12', 'PVTV_5']
    })

    const base = {
      pinned: [],
      recent: [],
      lastViewByProject: {},
      activeProject: null
    }
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: { '': ['PVTV_1'] }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: { '   ': ['PVTV_1'] }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: { [projectA]: [''] }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: { [projectA]: ['   '] }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: { [projectA]: [123] }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: {
          ['k'.repeat(MAX_PROJECT_VIEW_ORDER_KEY_LENGTH + 1)]: ['PVTV_1']
        }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: {
          [projectA]: ['v'.repeat(MAX_PROJECT_VIEW_ORDER_ID_LENGTH + 1)]
        }
      }).success
    ).toBe(false)
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: {
          [projectA]: Array.from({ length: MAX_PROJECT_VIEW_ORDER_VIEWS + 1 }, (_, i) => `v_${i}`)
        }
      }).success
    ).toBe(false)
    const tooManyProjects = Object.fromEntries(
      Array.from({ length: MAX_PROJECT_VIEW_ORDER_PROJECTS + 1 }, (_, i) => [
        `organization:org:${i + 1}`,
        ['PVTV_1']
      ])
    )
    expect(
      GitHubProjectSettingsSchema.safeParse({
        ...base,
        viewOrderByProject: tooManyProjects
      }).success
    ).toBe(false)
  })
})
