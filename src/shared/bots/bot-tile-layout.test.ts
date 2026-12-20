import { describe, expect, it } from 'vitest'
import {
  botTileLeaves,
  canSplitBotTile,
  removeBotTile,
  setBotTileRatio,
  splitBotTile,
  validateBotTileState,
  type BotTileLeaf,
  type BotTileWindowState
} from './bot-tile-layout'

const leaf = (paneId: string): BotTileLeaf => ({
  type: 'leaf',
  paneId,
  botId: paneId,
  hostId: 'local'
})

describe('bot tile layout', () => {
  it('preserves nested panes, focuses duplicates, collapses closed panes and prunes missing bots', () => {
    let state: BotTileWindowState = { root: leaf('a'), focusedPaneId: 'a' }
    state = splitBotTile(state, 'a', leaf('b'), 'horizontal')
    state = splitBotTile(state, 'b', leaf('c'), 'vertical')
    state = splitBotTile(state, 'c', leaf('d'), 'horizontal')
    state = splitBotTile(state, 'a', leaf('c'), 'horizontal')
    expect(state.focusedPaneId).toBe('c')
    expect(botTileLeaves(state.root).map((item) => item.paneId)).toEqual(['a', 'b', 'c', 'd'])
    state = { ...state, root: setBotTileRatio(state.root!, ['second'], 1) }
    expect(state.root).toMatchObject({ second: { ratio: 0.85 } })
    state = removeBotTile(state, 'c')
    expect(state.focusedPaneId).toBe('d')
    state = validateBotTileState(state, (_, botId) => botId !== 'b' && botId !== 'd')
    expect(state).toEqual({ root: leaf('a'), focusedPaneId: 'a' })
  })
  it('requires both panes to meet their minimum dimensions', () => {
    expect(canSplitBotTile(648, 240, 'horizontal', 8)).toBe(true)
    expect(canSplitBotTile(647, 240, 'horizontal', 8)).toBe(false)
    expect(canSplitBotTile(320, 488, 'vertical', 8)).toBe(true)
    expect(canSplitBotTile(320, 487, 'vertical', 8)).toBe(false)
  })
})
