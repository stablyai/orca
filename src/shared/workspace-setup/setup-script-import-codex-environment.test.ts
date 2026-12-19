import { expect, it } from 'vitest'
import { inspectSetupScriptImportCandidates } from './setup-script-imports'

it('offers the decoded Codex script even when a later example contains another setup table', async () => {
  const text = String.raw`[setup]
script = """
printf '%s\\n' \"hello\"
"""
[docs]
example = '''
[setup]
script = "sample"
'''
[actions.build]
command = "build"`

  const candidates = await inspectSetupScriptImportCandidates(async (path) =>
    path === '.codex/environments/environment.toml' ? text : null
  )
  expect(candidates).toEqual([
    {
      provider: 'codex',
      label: 'Codex environment',
      files: ['.codex/environments/environment.toml'],
      setup: String.raw`printf '%s\n' "hello"`,
      unsupportedFields: ['[actions.build]']
    }
  ])
})
