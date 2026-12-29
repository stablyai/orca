import { describe, expect, it } from 'vitest'
import { PLUGIN_ENUM_SINCE_KEY } from './plugin-engine-floor-keys'
import { pluginSchemaGeneratedFiles } from './plugin-json-schema'
import {
  PLUGIN_HOOKS_SINCE,
  PLUGIN_ORCHESTRATION_WORKER_START_HOOK_SINCE
} from './plugin-schema-field-docs'
import {
  formatPluginEnumSinceNote,
  renderPluginSchemaReference
} from './plugin-schema-reference-doc'

describe('plugin-schema-reference-doc enum-since rendering', () => {
  it('omits enum-since note when all values match or predate the field since floor', () => {
    expect(
      formatPluginEnumSinceNote({
        type: 'string',
        enum: ['a', 'b'],
        'x-orca-since': '1.4.248',
        [PLUGIN_ENUM_SINCE_KEY]: { a: '1.4.248', b: '1.4.160' }
      })
    ).toBe('')
  })

  it('groups newer enum values by version in ascending semver order', () => {
    expect(
      formatPluginEnumSinceNote({
        type: 'string',
        enum: ['v1', 'late', 'midA', 'midB'],
        'x-orca-since': '1.4.160',
        [PLUGIN_ENUM_SINCE_KEY]: {
          v1: '1.4.160',
          late: '1.4.329',
          midA: '1.4.245',
          midB: '1.4.245'
        }
      })
    ).toBe('Newer values: `midA`, `midB` (since 1.4.245); `late` (since 1.4.329).')
  })

  it('renders newer enum floors in the reference table while keeping the field Since column', () => {
    const rendered = renderPluginSchemaReference(
      {
        title: 'Test manifest',
        type: 'object',
        properties: {
          event: {
            type: 'string',
            enum: ['terminal.send', 'orchestration.workerStart.before'],
            description: 'Hook the worker handles.',
            'x-orca-since': '1.4.248',
            [PLUGIN_ENUM_SINCE_KEY]: {
              'terminal.send': '1.4.248',
              'orchestration.workerStart.before': '1.4.329'
            }
          }
        },
        required: ['event']
      },
      {
        file: 'orca-plugin.json',
        schemaFile: 'test.schema.json',
        sinceNote: 'Since note.'
      }
    )

    expect(rendered).toContain(
      '| `event` | `"terminal.send"` \\| `"orchestration.workerStart.before"` | yes | 1.4.248 | Hook the worker handles. Newer values: `orchestration.workerStart.before` (since 1.4.329). |'
    )
  })

  it('documents orchestration.workerStart.before engine floor in generated plugin-manifest.md', () => {
    const manifestDoc = pluginSchemaGeneratedFiles()['docs/reference/plugin-manifest.md']
    const eventRow = manifestDoc
      .split('\n')
      .find(
        (line) =>
          line.startsWith('| `event` |') && line.includes('orchestration.workerStart.before')
      )

    expect(eventRow).toBeDefined()
    expect(eventRow).toContain(`| yes | ${PLUGIN_HOOKS_SINCE} |`)
    expect(eventRow).toContain(
      `Newer values: \`orchestration.workerStart.before\` (since ${PLUGIN_ORCHESTRATION_WORKER_START_HOOK_SINCE}).`
    )
  })
})
