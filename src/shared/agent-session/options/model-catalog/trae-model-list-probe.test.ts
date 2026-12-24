import { expect, it } from 'vitest'
import { parseTraeModelList } from './trae-model-list-probe'

it('preserves Trae launch selectors even when aliases share a backend or display name', () => {
  const rows = [
    { name: 'Fast', config_name: 'work-fast', backend_model: 'shared' },
    { name: 'Fast', config_name: 'team-fast', backend_model: 'shared' },
    { name: 'My-Model', real_name: 'my-model', context_window: 64000 },
    { name: 'Duplicate', config_name: 'work-fast' },
    { real_name: 'backend-only' },
    { name: '--version' },
    { name: 'unsafe\u001bselector' },
    null
  ]
  expect(parseTraeModelList(JSON.stringify(rows))).toEqual([
    { id: 'work-fast', label: 'Fast' },
    { id: 'team-fast', label: 'Fast' },
    { id: 'My-Model', label: 'My-Model', contextWindowTokens: 64000 }
  ])
})

it('returns no selectors for malformed JSON or a non-array listing', () => {
  expect(parseTraeModelList('not json')).toEqual([])
  expect(parseTraeModelList('{"name":"not-a-list"}')).toEqual([])
})

it('falls back to the model name and ignores metadata of the wrong type', () => {
  const rows = [{ name: 'My-Model', config_name: 42, description: false, context_window: '64000' }]
  expect(parseTraeModelList(JSON.stringify(rows))).toEqual([{ id: 'My-Model', label: 'My-Model' }])
})
