import { expect, it } from 'vitest'
import { queuePausedIds } from '../agent-session/view/queue-paused-ids'
import { pausedBotGroupQueues, resumeBotGroupQueues } from './bot-group-paused-queues'

const pause = { reason: 'restarted' } as const
const cards = ['a', 'b', 'c', 'd'].map((messageId) => ({ messageId }))

it('stops only the waiting messages the host says its pause stops', () => {
  const messages = [
    { messageId: 'a', state: 'waiting', queuePaused: true },
    { messageId: 'b', state: 'waiting', queuePaused: false },
    // An older host doesn't say.
    { messageId: 'c', state: 'waiting' },
    { messageId: 'd', state: 'returned', queuePaused: true },
    { messageId: 'already-sent', state: 'waiting', queuePaused: true }
  ] as const
  expect([...queuePausedIds(cards, messages, pause)]).toEqual(['a', 'c'])
  expect([...queuePausedIds(cards, messages, null)]).toEqual([])
  expect([...queuePausedIds(cards, null, pause)]).toEqual([])
})

function room() {
  const ran: string[] = []
  const queue = (name: string, answer: () => Promise<boolean>) => ({
    name,
    pausedIds: new Set([name]),
    resume: () => {
      ran.push(name)
      return answer()
    }
  })
  const queues = new Map([
    ['refuses', queue('refuses', async () => false)],
    ['fails', queue('fails', () => Promise.reject(new Error('offline')))],
    [
      'throws',
      queue('throws', () => {
        throw new Error('gone')
      })
    ],
    ['runs', queue('runs', async () => true)],
    ['removed', queue('removed', async () => true)],
    [
      'nothing-paused',
      { ...queue('nothing-paused', async () => true), pausedIds: new Set<string>() }
    ]
  ])
  const members = ['refuses', 'fails', 'throws', 'not-loaded', 'nothing-paused', 'runs']
  return {
    ran,
    paused: pausedBotGroupQueues(
      members.map((sessionId) => ({ sessionId })),
      ({ sessionId }) => queues.get(sessionId)
    )
  }
}

it('resumes every paused member of the room once, past one that refuses or fails', async () => {
  const { ran, paused } = room()
  expect(await resumeBotGroupQueues(paused)).toBe(false)
  expect(ran).toEqual(['refuses', 'fails', 'throws', 'runs'])
  expect(await resumeBotGroupQueues(paused.filter(({ name }) => name === 'runs'))).toBe(true)
})
