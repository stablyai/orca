import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { pluginContributionSummary } from './plugin-contribution-summary'
import { PLUGIN_TASK_SOURCES_SINCE } from '../manifest/plugin-schema-field-docs'

function baseManifest(overrides: Record<string, unknown> = {}) {
  return {
    manifestVersion: 2,
    id: 'gongfeng-tasks',
    name: 'Gongfeng Tasks',
    version: '1.0.0',
    execution: 'sandboxed-ui',
    engines: { orca: `>=${PLUGIN_TASK_SOURCES_SINCE}` },
    ...overrides
  }
}

describe('contributes.taskSources manifest validation', () => {
  it('accepts valid taskSources with repoHosts, fallback, and components ui', () => {
    const parsed = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            {
              id: 'gongfeng',
              title: 'Gongfeng',
              icon: 'branch',
              entry: 'src/task-source.tsx',
              ui: 'components',
              repoHosts: ['Git.WOA.com', 'git.internal.corp:8443'],
              fallback: true
            }
          ]
        }
      })
    )

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.manifest.contributes.taskSources).toEqual([
      {
        id: 'gongfeng',
        title: 'Gongfeng',
        icon: 'branch',
        entry: 'src/task-source.tsx',
        ui: 'components',
        repoHosts: ['git.woa.com', 'git.internal.corp:8443'],
        fallback: true
      }
    ])
  })

  it('enforces engines.orca floor and sandboxed-ui execution profile', () => {
    const oldEngine = parsePluginManifest(
      baseManifest({
        engines: { orca: '>=1.4.291' },
        contributes: {
          taskSources: [{ id: 'gongfeng', title: 'Gongfeng', entry: 'dist/index.html' }]
        }
      })
    )
    expect(oldEngine.ok).toBe(false)
    if (!oldEngine.ok) {
      expect(oldEngine.error).toContain(PLUGIN_TASK_SOURCES_SINCE)
    }

    const lowProfile = parsePluginManifest(
      baseManifest({
        execution: 'data',
        contributes: {
          taskSources: [{ id: 'gongfeng', title: 'Gongfeng', entry: 'dist/index.html' }]
        }
      })
    )
    expect(lowProfile.ok).toBe(false)
  })

  it('rejects duplicate ids, duplicate repoHosts, invalid hosts, and non-module components entries', () => {
    const duplicateIds = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            { id: 'gongfeng', title: 'One', entry: 'a.html' },
            { id: 'gongfeng', title: 'Two', entry: 'b.html' }
          ]
        }
      })
    )
    expect(duplicateIds.ok).toBe(false)

    const duplicateHosts = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            {
              id: 'gongfeng',
              title: 'Gongfeng',
              entry: 'a.html',
              repoHosts: ['git.woa.com', 'GIT.WOA.COM']
            }
          ]
        }
      })
    )
    expect(duplicateHosts.ok).toBe(false)

    const badHost = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            {
              id: 'gongfeng',
              title: 'Gongfeng',
              entry: 'a.html',
              repoHosts: ['https://git.woa.com/org/repo']
            }
          ]
        }
      })
    )
    expect(badHost.ok).toBe(false)

    const badComponentsEntry = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            {
              id: 'gongfeng',
              title: 'Gongfeng',
              entry: 'dist/index.html',
              ui: 'components'
            }
          ]
        }
      })
    )
    expect(badComponentsEntry.ok).toBe(false)

    const v1Manifest = parsePluginManifest({
      manifestVersion: 1,
      publisher: 'local',
      id: 'legacy-tracker',
      name: 'Legacy Tracker',
      version: '0.1.0',
      engines: { orca: '>=1.4.160' },
      pluginApi: 1,
      contributes: {
        taskSources: [
          {
            id: 'legacy',
            title: 'Legacy',
            entry: 'tasks.html'
          }
        ]
      }
    })
    expect(v1Manifest.ok).toBe(false)

    const longTitle = 'T'.repeat(200)
    const parsedLong = parsePluginManifest(
      baseManifest({
        contributes: {
          taskSources: [
            {
              id: 'long-title',
              title: longTitle,
              entry: 'tasks.html'
            }
          ]
        }
      })
    )
    expect(parsedLong.ok).toBe(true)
    if (parsedLong.ok) {
      const summary = pluginContributionSummary(parsedLong.manifest)
      const item = summary.find((entry) => entry.kind === 'taskSources')
      expect(item?.name.length).toBeLessThanOrEqual(160)
    }
  })
})
