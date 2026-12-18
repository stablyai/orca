import { expect, it } from 'vitest'
import { admitBotDockAnswer, admitBotDockSnapshot } from './bot-dock-snapshot'

it('carries a Codex option id, which packs the question and label, from the ask to its answer', () => {
  // Question `q` with a 23-character Chinese label: 209 characters once encoded.
  const optionId = `q:${encodeURIComponent('选'.repeat(23))}`
  const ask = {
    id: 'session|item|1',
    kind: 'question',
    text: 'Pick one',
    detail: null,
    options: [{ id: optionId, label: '选'.repeat(23), description: null }],
    oneClick: true
  }
  const bot = {
    hostId: 'local',
    id: 'b',
    name: 'B',
    avatar: null,
    signal: 'attention',
    paused: false
  }
  expect(admitBotDockSnapshot({ bots: [{ ...bot, ask }] })?.bots[0]?.ask?.options[0]?.id).toBe(
    optionId
  )
  expect(admitBotDockAnswer({ hostId: 'local', id: 'b', askId: ask.id, optionId })?.optionId).toBe(
    optionId
  )
})
