import { describe, expect, it } from 'vitest'
import { parseDevinModelList } from './devin-model-list-probe'

// Trimmed from `devin models list` (devin 3000.17.20).
const DEVIN_MODEL_LISTING = `Available models (58 families)

Adaptive (adaptive)
  adaptive  Adaptive  [$0.5 / 1M Input · $0.1 / 1M Cached input · $2 / 1M Output]

SWE-2 (swe-2)
  aliases: swe
  swe-2-high              SWE-2 High              [262K context, Free]
  swe-2-medium            SWE-2 Medium            [262K context, Free]
  swe-2-max               SWE-2 Max               [262K context, Free]

SWE-2 Flash (swe-2-flash)
  swe-2-flash-medium            SWE-2 Flash Medium            [262K context, Free]
  swe-2-flash-high              SWE-2 Flash High              [262K context, Free, new]

Pass a family slug, alias, or model UID to \`--model\` (e.g. \`--model opus\`)
or switch models in a session with \`/model <name>\`.
`

describe('parseDevinModelList', () => {
  it('reads variant rows and skips family headers, aliases and the footer', () => {
    expect(parseDevinModelList(DEVIN_MODEL_LISTING)).toEqual([
      { id: 'adaptive', label: 'Adaptive' },
      { id: 'swe-2-high', label: 'SWE-2 High' },
      { id: 'swe-2-medium', label: 'SWE-2 Medium' },
      { id: 'swe-2-max', label: 'SWE-2 Max' },
      { id: 'swe-2-flash-medium', label: 'SWE-2 Flash Medium' },
      { id: 'swe-2-flash-high', label: 'SWE-2 Flash High' }
    ])
  })

  it('returns no models when the listing header is absent', () => {
    expect(
      parseDevinModelList('not a model listing\n  swe-2-high  SWE-2 High  [262K context, Free]')
    ).toEqual([])
  })
})
