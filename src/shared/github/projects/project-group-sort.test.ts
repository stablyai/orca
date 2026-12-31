import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { groupRowsByField, sortRows } from './project-group-sort'
import type { GitHubProjectField, GitHubProjectRow, GitHubProjectTable } from './project-types'

const TEXT_FIELD: GitHubProjectField = {
  kind: 'field',
  id: 'F_text',
  name: 'Notes',
  dataType: 'TEXT'
}

function row(id: string, text: string, position: number): GitHubProjectRow {
  return {
    id,
    itemType: 'ISSUE',
    content: {
      number: 1,
      title: 't',
      body: null,
      url: null,
      state: null,
      stateReason: null,
      isDraft: null,
      repository: null,
      assignees: [],
      labels: [],
      parentIssue: null,
      issueType: null
    },
    fieldValuesByFieldId: { [TEXT_FIELD.id]: { kind: 'text', fieldId: TEXT_FIELD.id, text } },
    updatedAt: '2026-01-01T00:00:00Z',
    position
  }
}

function tableWithSort(): GitHubProjectTable {
  return {
    project: { id: 'P', owner: 'o', ownerType: 'organization', number: 1, title: 'p', url: '' },
    selectedView: {
      id: 'V',
      number: 1,
      name: 'v',
      layout: 'TABLE_LAYOUT',
      filter: '',
      fields: [],
      groupByFields: [],
      sortByFields: [{ field: TEXT_FIELD, direction: 'ASC' }]
    },
    rows: [],
    totalCount: 0,
    parentFieldDropped: false
  }
}

// Turkish clients pair I with ı and İ with i; a default-locale sort reorders these names, so the
// same project would read in a different order on devices of different languages.
const TURKISH_I_NAMES = ['ırak', 'iraq', 'İstiklal', 'Ideal']

const pinnedEnOrder = (names: readonly string[]): string[] =>
  [...names].sort((a, b) => a.localeCompare(b, 'en'))

describe('project-group-sort', () => {
  it('orders group labels like the pinned en collator regardless of the device locale', () => {
    const groups = groupRowsByField(
      TEXT_FIELD,
      TURKISH_I_NAMES.map((name, at) => row(name, name, at))
    )
    expect(groups.map((group) => group.label)).toEqual(pinnedEnOrder(TURKISH_I_NAMES))
  })

  it('orders sorted rows like the pinned en collator regardless of the device locale', () => {
    const rows = TURKISH_I_NAMES.map((name, at) => row(name, name, at))
    expect(sortRows(tableWithSort(), rows).map((entry) => entry.id)).toEqual(
      pinnedEnOrder(TURKISH_I_NAMES)
    )
  })

  // The checks above inherit this process's locale, which an English development or CI machine
  // shares with the pin; a reverted (default-locale) comparison would still pass them there.
  // Run the same case in a child Node with a Turkish default locale, where it would not.
  it('keeps the pinned order in a child process with a Turkish default locale', () => {
    const script = `
      const { groupRowsByField } = await import(${JSON.stringify(
        pathToFileURL(new URL('./project-group-sort.ts', import.meta.url).pathname).href
      )})
      const field = { kind: 'field', id: 'F', name: 'Notes', dataType: 'TEXT' }
      const rows = ${JSON.stringify(TURKISH_I_NAMES)}.map((name, at) => ({
        id: name,
        itemType: 'ISSUE',
        content: { title: 't', assignees: [], labels: [] },
        fieldValuesByFieldId: { F: { kind: 'text', fieldId: 'F', text: name } },
        updatedAt: '2026-01-01T00:00:00Z',
        position: at
      }))
      process.stdout.write(groupRowsByField(field, rows).map((group) => group.label).join('\\n'))
    `
    // Node, not this process: the test runtime's default locale cannot be overridden from env.
    const run = spawnSync('node', ['--import', 'tsx', '--input-type=module', '--eval', script], {
      cwd: new URL('../../../../', import.meta.url).pathname,
      env: { ...process.env, LC_ALL: 'tr_TR.UTF-8', LANG: 'tr_TR.UTF-8' },
      encoding: 'utf8'
    })
    if (run.status !== 0) {
      console.log('child stderr:', run.stderr?.slice(0, 500))
    }
    expect(run.status).toBe(0)
    expect(run.stdout.split('\n')).toEqual(pinnedEnOrder(TURKISH_I_NAMES))
  })
})
