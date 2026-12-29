import { describe, expect, it } from 'vitest'
import type { LiveLaneInput } from './live-session-protocol'
import { LiveTurnTaking } from './live-turn-taking'

function session() {
  let now = 0
  const timers: { at: number; run: () => void }[] = []
  const inputs: LiveLaneInput[] = []
  const turns = new LiveTurnTaking(
    {
      now: () => now,
      setTimer: (run, ms) => {
        const timer = { at: now + ms, run }
        timers.push(timer)
        return () => void timers.splice(timers.indexOf(timer), 1)
      }
    },
    (input) => inputs.push(input)
  )
  const advance = (ms: number): void => {
    now += ms
    for (const timer of timers.filter((candidate) => candidate.at <= now)) {
      timers.splice(timers.indexOf(timer), 1)
      timer.run()
    }
  }
  const sent = (): string[] =>
    inputs.flatMap((input) => (input.type === 'turn_end' ? [input.turn.text] : []))
  return { turns, advance, sent, inputs }
}

describe('LiveTurnTaking', () => {
  it('sends a turn only once the speaker has stayed quiet past the turn pause', () => {
    const { turns, advance, sent } = session()
    turns.speech(true)
    turns.partial('Rename the')
    turns.final('Rename the function.')
    turns.speech(false)
    advance(400)
    // Speaking again inside the pause keeps the turn open.
    turns.speech(true)
    advance(2000)
    expect(sent()).toEqual([])
    turns.final('Only in the tests folder.')
    turns.speech(false)
    advance(549)
    expect(sent()).toEqual([])
    advance(1)
    expect(sent()).toEqual(['Rename the function. Only in the tests folder.'])
  })

  it('waits longer when the words stop mid-sentence', () => {
    const { turns, advance, sent } = session()
    turns.final('Renombra la función y')
    advance(1000)
    expect(sent()).toEqual([])
    advance(650)
    expect(sent()).toEqual(['Renombra la función y'])
  })

  it('sends each word once when a turn is sent in the middle of a phrase', () => {
    const { turns, advance, sent } = session()
    turns.partial('Rename the function')
    turns.endTurn('explicit')
    // The speech host knows nothing of the send: it keeps posting the whole phrase.
    turns.partial('Rename the function and run')
    turns.final('Rename the function and run the tests.')
    advance(5000)
    expect(sent()).toEqual(['Rename the function', 'and run the tests.'])
    // Sent early and then heard differently: the corrected phrase is sent whole, so no word is lost.
    turns.partial('What do you think')
    turns.endTurn('explicit')
    turns.final('What does the function do?')
    advance(5000)
    expect(sent().slice(2)).toEqual(['What do you think', 'What does the function do?'])
  })

  it('does not send a word the recognizer took back, nor take the rest of a sent phrase for a command', () => {
    const { turns, advance, sent, inputs } = session()
    turns.partial('Rename it')
    turns.endTurn('explicit')
    turns.partial('Rename it again')
    turns.partial('Rename it')
    expect(turns.segments).toEqual([])
    turns.endTurn('explicit')
    turns.final('Rename it.')
    expect(sent()).toEqual(['Rename it'])

    turns.partial('Tell me when to')
    turns.endTurn('explicit')
    turns.final('Tell me when to stop.')
    advance(5000)
    expect(sent().slice(1)).toEqual(['Tell me when to', 'stop.'])
    expect(inputs.some((input) => input.type === 'command')).toBe(false)
  })

  it('keeps a spoken command out of the turn and takes back unsent words on discard', () => {
    const { turns, advance, sent, inputs } = session()
    turns.final('Delete the build folder.')
    turns.final('Scratch that.')
    turns.final('Stop.')
    advance(5000)
    expect(sent()).toEqual([])
    expect(inputs.flatMap((input) => (input.type === 'command' ? [input.command] : []))).toEqual([
      'discard',
      'stop'
    ])
    turns.final('Stop the dev server.')
    advance(550)
    expect(sent()).toEqual(['Stop the dev server.'])
  })

  it("keeps a closed session's last words apart from the phrase the next session is hearing", () => {
    const { turns, advance, sent } = session()
    turns.partial('Check the build')
    turns.endTurn('explicit')
    turns.partial('Check the build and the tests')
    // The model is switched: the first session closes while the next one already hears.
    const late = turns.handOff()
    turns.partial('then deploy')
    late.final('Check the build and the tests.')

    expect(turns.segments.map((segment) => segment.text)).toEqual(['and the tests.', 'then deploy'])
    expect(late.settle()).toBe('')
    turns.final('Then deploy it.')
    advance(5000)
    expect(sent()).toEqual(['Check the build', 'and the tests. Then deploy it.'])
  })

  it('hands back the words a closed session showed but never confirmed, and holds the turn until then', () => {
    const { turns, advance, sent } = session()
    turns.final('Open the settings.')
    turns.partial('and turn off')
    const late = turns.handOff()
    advance(5000)
    expect(sent()).toEqual([])

    expect(late.settle()).toBe('and turn off')
    advance(5000)
    expect(sent()).toEqual(['Open the settings.'])
  })
})
