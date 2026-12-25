import { expect, it } from 'vitest'
import { DictationTranscript } from './dictation-transcript'

it('supersedes a phone preview when a final adds no words', () => {
  const transcript = new DictationTranscript()
  transcript.accept({ type: 'final', text: 'Deploy now.' })
  transcript.accept({ type: 'partial', text: 'U' })
  transcript.accept({ type: 'final', text: '' })

  expect(transcript.snapshot()).toEqual({
    revision: 3,
    committed: 'Deploy now.',
    tentative: '',
    text: 'Deploy now.'
  })
})
