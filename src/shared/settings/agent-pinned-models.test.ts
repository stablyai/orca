import { describe, expect, it } from 'vitest'
import { stepPinnedModel } from './agent-pinned-models'

const LISTED = new Set(['a', 'b', 'c'])

describe('stepPinnedModel', () => {
  it('pins an unpinned model last and unpins the last pin', () => {
    expect(stepPinnedModel(['a', 'b'], LISTED, 'c', -1)).toEqual(['a', 'b', 'c'])
    expect(stepPinnedModel(['a', 'b'], LISTED, 'b', 1)).toEqual(['a'])
    expect(stepPinnedModel(['a', 'gone'], LISTED, 'a', 1)).toEqual(['gone'])
  })

  it('moves over a pin the agent no longer lists and keeps that pin', () => {
    expect(stepPinnedModel(['a', 'gone', 'b'], LISTED, 'b', -1)).toEqual(['b', 'a', 'gone'])
    expect(stepPinnedModel(['a', 'gone', 'b'], LISTED, 'a', 1)).toEqual(['gone', 'b', 'a'])
  })

  it('changes nothing for the top pin going up or an unpinned model going down', () => {
    expect(stepPinnedModel(['gone', 'a', 'b'], LISTED, 'a', -1)).toEqual(['gone', 'a', 'b'])
    expect(stepPinnedModel(['a', 'b'], LISTED, 'c', 1)).toEqual(['a', 'b'])
  })
})
