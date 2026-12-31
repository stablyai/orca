import { afterEach, expect, it, vi } from 'vitest'
import { Document } from 'yaml'
import { parseOrcaYaml, parseOrcaYamlFile } from './orca-yaml'

afterEach(() => vi.restoreAllMocks())

it('rejects repeated flat map merges before conversion', () => {
  const toJS = vi.spyOn(Document.prototype, 'toJS')
  const fields = Array.from({ length: 2000 }, (_, index) => `  ignored${index}: x`).join('\n')
  const tabs = Array.from({ length: 96 }, () => '  - <<: *base').join('\n')
  expect(
    parseOrcaYaml(`base: &base\n  command: pnpm dev\n${fields}\ndefaultTabs:\n${tabs}\n`)
  ).toBeNull()
  expect(toJS).not.toHaveBeenCalled()
})

it('rejects nested merge sequences before their expansion is converted', () => {
  const toJS = vi.spyOn(Document.prototype, 'toJS')
  let source = 'base0: &base0 { command: pnpm dev }\n'
  for (let level = 1; level <= 10; level += 1) {
    source += `base${level}: &base${level} { <<: [${Array(4)
      .fill(`*base${level - 1}`)
      .join(', ')}] }\n`
  }
  expect(parseOrcaYaml(`${source}defaultTabs: [{ <<: *base10 }]`)).toBeNull()
  expect(toJS).not.toHaveBeenCalled()
})

it('preserves merge precedence, literal merge keys, and redefined anchors', () => {
  expect(
    parseOrcaYaml(`
first: &defaults { command: first }
second: &other { command: second, title: shared }
defaultTabs:
  - <<: [*defaults, *other]
    title: explicit
  - "<<": *other
    command: literal
replacement: &defaults { command: replacement }
more: &more { <<: *defaults }
scripts:
  setup: ready
`)
  ).toMatchObject({
    defaultTabs: [{ title: 'explicit', command: 'first' }, { command: 'literal' }]
  })
  expect(
    parseOrcaYaml(`
first: &defaults { command: first }
second: &defaults { command: second }
defaultTabs:
  - <<: *defaults
`)
  ).toMatchObject({ defaultTabs: [{ command: 'second' }] })
})

it('treats a file that names the archive script twice as unreadable', () => {
  const twice = 'scripts:\n  archive: ./keep.sh\n  archive: ./delete.sh\n'
  expect(parseOrcaYamlFile(twice)).toBeUndefined()
})
