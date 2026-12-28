import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SOURCES, run } from '../../.github/scripts/model-catalog.mjs'

const claude = (id, name, min) => ({
  id,
  name,
  section: 'main',
  offered_on: ['first_party'],
  runtime: { family: 'opus', effort_levels: ['low', 'high'] },
  ...(min && { min_claude_code_version: min })
})
const LIST = `{
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "models": [
    {
      "agent": "claude",
      "id": "claude-opus-5-6",
      "name": "Opus 5.6",
      "minVersion": "2.1.354",
      "runsFrom": "2.1.290",
      "family": "opus",
      "section": "main",
      "efforts": ["low", "high"]
    }
  ]
}
`
const KNOWN = claude('claude-opus-5-6', 'Opus 5.6', '2.1.290')
const OLD = { ...claude('claude-opus-5-5', 'Opus 5.5'), section: 'overflow' }
let dir
let file
let answers
let printed

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'model-catalog-'))
  file = join(dir, 'list.json')
  await writeFile(file, LIST)
  answers = { version: 7, rows: [KNOWN, OLD] }
  await go('check')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function go(...command) {
  printed = ''
  const cc = { model_selector_config: [{ id: 'cc', models: answers.rows }] }
  const head = { schema_version: 1, version: answers.version, expires_at: '2999-01-01T00:00:00Z' }
  const sol = { slug: 'gpt-6-sol', display_name: 'GPT-6 Sol', visibility: 'hide', priority: 1 }
  const neon = { id: 'gemini-4-neon', name: 'Gemini 4 Neon', tool_call: true }
  const docs = {
    anthropic: { ...head, surfaces: { cc } },
    openai: { models: [{ ...sol, upgrade: null, minimal_client_version: '0.155.0' }] },
    modelsdev: {
      anthropic: { models: {} },
      openai: { models: {} },
      google: { models: { 'gemini-4-neon': neon } }
    }
  }
  const source = (url) => Object.keys(SOURCES).find((key) => SOURCES[key][0] === url)
  const fetch = async (url) => Response.json(docs[source(url)])
  const out = (text) => (printed += text)
  const args = [...command, '--state', join(dir, 'memory'), '--file', file]
  return run(args, { fetch, out, readers: [''] })
}
const listed = async () => JSON.parse(await readFile(file, 'utf8')).models.map((row) => row.id)
const batch = () => /^Batch (\w+)/.exec(printed)[1]

it('changes nothing when a source answers with an older version', async () => {
  answers = { version: 6, rows: [OLD, claude('claude-opus-5-6', 'Opus 5.6', '2.1.300')] }
  expect(await go('check')).toBe(1)
  expect(await go('check')).toBe(1)
  answers.version = '8'
  expect(await go('check')).toBe(0)
  expect(printed).toMatch(
    /Failed three times in a row\n- anthropic: changed form\n\nThe list file stays/
  )
  answers.version = 8
  expect(await go('check')).toBe(0)
  expect(printed).toContain('claude-opus-5-6: runsFrom 2.1.290 -> 2.1.300')
})

it('writes the exact batch that was shown, and only over the list it was made from', async () => {
  answers.rows = [KNOWN, OLD, claude('claude-opus-5-7', 'Opus 5.7')]
  await go('check')
  const shown = batch()
  answers.rows = [KNOWN, OLD, claude('claude-opus-5-8', 'Opus 5.8')]
  await go('check')
  await go('ack', shown)
  expect(await go('check')).toBe(0)

  await writeFile(file, `${LIST}\n`)
  await expect(go('write', shown)).rejects.toThrow('run check again')
  expect(await readFile(file, 'utf8')).toBe(`${LIST}\n`)

  await writeFile(file, LIST)
  await go('write', shown)
  expect(await listed()).toEqual(['claude-opus-5-6', 'claude-opus-5-7'])
  const { updatedAt } = JSON.parse(await readFile(file, 'utf8'))
  expect(Date.parse(updatedAt)).toBeGreaterThan(Date.parse('2026-01-01T00:00:00.000Z'))
})

it('offers one release once, whatever its spelling', async () => {
  const spellings = ['claude-opus-5-7-20261201', 'claude-5-7-opus', 'claude-opus-5-7']
  answers.rows = [KNOWN, OLD, ...spellings.map((id) => claude(id, 'Opus 5.7'))]
  await go('check')
  const shown = batch()
  await go('write', shown)
  await go('ack', shown)
  expect(await listed()).toEqual(['claude-opus-5-6', 'claude-opus-5-7'])
  answers.rows = [KNOWN, OLD, claude(spellings[1], 'Opus 5.7')]
  expect(await go('check')).toBe(1)
})

it('keeps a broken row out, and its text out of the report, beside good ones', async () => {
  const broken = [
    claude('claude-opus-5-8\n\u001B[0m', 'Opus 5.8'),
    claude('claude-opus-5-9', '[Opus 5.9](https://example.invalid)'),
    claude('claude-opus-6', 'Opus 6', '99.99.99')
  ]
  answers.rows = [
    KNOWN,
    OLD,
    ...broken,
    { ...claude('claude-opus-5-8', 'Opus 5.8'), status: 'preview' },
    claude('claude-opus-5-7', 'Opus 5.7')
  ]
  expect(await go('check')).toBe(0)
  await go('write', batch())
  expect(printed).toContain('row 3: not a release id; row 4: unusual name; row 5: implausible')
  expect(printed).not.toMatch(/\[0m|example|99\.99/)
  expect(await listed()).toEqual(['claude-opus-5-6', 'claude-opus-5-7'])
  answers.rows = [{ ...KNOWN, status: 'active' }, OLD, claude('claude-opus-5-7', 'Opus 5.7')]
  expect(await go('check')).toBe(1)
})
