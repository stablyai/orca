import { describe, expect, it } from 'vitest'
import { DictationTranscript } from './dictation-transcript'

describe('DictationTranscript', () => {
  it('clears tentative text and bumps revision when a final event is empty', () => {
    const transcript = new DictationTranscript()
    transcript.accept({ type: 'partial', text: 'Um' })
    transcript.accept({ type: 'final', text: '' })

    expect(transcript.snapshot()).toEqual({
      revision: 2,
      committed: '',
      tentative: '',
      text: ''
    })
  })

  it('clears tentative text on a whitespace-only final while keeping committed text', () => {
    const transcript = new DictationTranscript()
    transcript.accept({ type: 'final', text: 'Hello world' })
    transcript.accept({ type: 'partial', text: 'uh' })
    transcript.accept({ type: 'final', text: '   ' })

    expect(transcript.snapshot()).toEqual({
      revision: 3,
      committed: 'Hello world',
      tentative: '',
      text: 'Hello world'
    })
  })

  it('does not bump revision for an empty final when tentative text is already empty', () => {
    const transcript = new DictationTranscript()
    transcript.accept({ type: 'final', text: 'Hello' })
    transcript.accept({ type: 'final', text: '' })

    expect(transcript.snapshot()).toEqual({
      revision: 1,
      committed: 'Hello',
      tentative: '',
      text: 'Hello'
    })
  })

  it('commits non-empty final chunks and clears tentative text', () => {
    const transcript = new DictationTranscript()
    transcript.accept({ type: 'partial', text: 'Hel' })
    transcript.accept({ type: 'final', text: 'Hello' })
    transcript.accept({ type: 'partial', text: 'wor' })
    transcript.accept({ type: 'final', text: 'world' })

    expect(transcript.snapshot()).toEqual({
      revision: 4,
      committed: 'Hello world',
      tentative: '',
      text: 'Hello world'
    })
  })
})
