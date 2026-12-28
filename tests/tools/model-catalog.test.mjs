import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SOURCES, run } from '../../.github/scripts/model-catalog.mjs'

const dirs = []
afterEach(() => Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))))

const cl = (id, name, family, min = null) =>
  JSON.parse(
    `{"id":"${id}","name":"${name}","section":"main","min_claude_code_version":${JSON.stringify(min)},"runtime":{"family":"${family}","effort_levels":["low","high"]}}`
  )
const ox = (slug, name, min) =>
  JSON.parse(
    `{"slug":"${slug}","display_name":"${name}","visibility":"list","priority":1,"minimal_client_version":"${min}","upgrade":null}`
  )
const anth = (m) =>
  JSON.stringify({
    version: 10,
    surfaces: { cc: { model_selector_config: [{ id: 'cc', models: m }] } }
  })
const oai = (models) => JSON.stringify({ models })
const md = (a = {}, o = {}, g = {}) =>
  JSON.stringify({ anthropic: { models: a }, openai: { models: o }, google: { models: g } })
const mockFetch = (map) => async (url) => {
  if (map[url] instanceof Error) {
    throw map[url]
  }
  return new Response(map[url], { status: map[url] ? 200 : 500 })
}
const BASE =
  '{"models":[{"agent":"claude","id":"claude-opus-5-6","name":"Opus 5.6","minVersion":"2.1.354","runsFrom":null,"listedFrom":"2.1.354","family":"opus","section":"main","efforts":["low","high"]},{"agent":"codex","id":"gpt-6.3-astra","name":"GPT-6.3 Astra","minVersion":"0.177.3","runsFrom":"0.177.0"}]}\n'
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'mc-test-'))
  dirs.push(dir)
  const [file, state] = [join(dir, 'catalog.json'), join(dir, 'state.json')]
  await writeFile(file, BASE)
  return { file, state }
}

it('skips a broken row beside a good one and preserves existing data', async () => {
  const { file } = await setup()
  const out = []
  const m = [
    cl('claude-opus-5-6', 'Opus 5.6', 'opus'),
    cl('claude-opus-5-7', 'Opus 5.7', 'opus', 'bad'),
    cl('claude-sonnet-5-7', 'Sonnet 5.7', 'sonnet', '2.1.400')
  ]
  const fetch = mockFetch({
    [SOURCES.anthropic.url]: anth(m),
    [SOURCES.openai.url]: oai([ox('gpt-6.3-astra', 'GPT-6.3 Astra', '0.177.0')]),
    [SOURCES.modelsdev.url]: md()
  })
  expect(
    await run(['write', '--file', file, '--apply'], { fetch, stdout: (s) => out.push(s) })
  ).toBe(0)
  const ids = JSON.parse(await readFile(file, 'utf8')).models.map((r) => r.id)
  expect(ids).toEqual(['claude-opus-5-6', 'claude-sonnet-5-7', 'gpt-6.3-astra'])
  expect(out.join('\n')).toContain('anthropic: skipped claude-opus-5-7')
})

it('preserves data on source failure, alerts once at 3 failures, and resets broken state quietly', async () => {
  const { file, state } = await setup()
  const out = []
  const down = {
    [SOURCES.anthropic.url]: anth([cl('claude-opus-5-6', 'Opus 5.6', 'opus')]),
    [SOURCES.openai.url]: new Error('down'),
    [SOURCES.modelsdev.url]: md()
  }
  const go = (args) => run(args, { fetch: mockFetch(down), stdout: (s) => out.push(s) })
  expect(await go(['check', '--file', file, '--state', state])).toBe(1)
  expect(await go(['check', '--file', file, '--state', state])).toBe(1)
  expect(await go(['check', '--file', file, '--state', state])).toBe(0)
  expect(out.join('\n')).toContain('source-incident: openai')
  expect(await go(['ack', '--state', state])).toBe(0)
  expect(await go(['check', '--file', file, '--state', state])).toBe(1)
  await writeFile(state, '{broken')
  expect(await go(['check', '--file', file, '--state', state])).toBe(1)
})

it('announces a model present in two sources once and stays quiet after ack', async () => {
  const { file, state } = await setup()
  const out = []
  const m = [cl('claude-opus-5-6', 'Opus 5.6', 'opus'), cl('claude-opus-5-7', 'Opus 5.7', 'opus')]
  const map = {
    [SOURCES.anthropic.url]: anth(m),
    [SOURCES.openai.url]: oai([ox('gpt-6.3-astra', 'GPT-6.3 Astra', '0.177.0')]),
    [SOURCES.modelsdev.url]: md(
      { 'claude-opus-5-7': { name: 'Claude Opus 5.7' } },
      {},
      { 'gemini-5-pro': { name: 'Gemini 5 Pro', tool_call: true } }
    )
  }
  const go = (args) => run(args, { fetch: mockFetch(map), stdout: (s) => out.push(s) })
  expect(await go(['check', '--file', file, '--state', state])).toBe(0)
  expect(out.join('\n').match(/anthropic:claude-opus-5-7/g)?.length).toBe(1)
  expect(out.join('\n')).toContain('claude, opencode, omp, pi')
  expect(out.join('\n')).toContain('google:gemini-5-pro')
  expect(out.join('\n')).toContain('antigravity: not known yet')
  expect(await go(['ack', '--state', state])).toBe(0)
  expect(await go(['check', '--file', file, '--state', state])).toBe(1)
})
