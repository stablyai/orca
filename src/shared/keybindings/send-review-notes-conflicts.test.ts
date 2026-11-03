import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts } from './formatting'

describe('send review notes conflicts', () => {
  it('flags the global send-review-notes command against browser chords that win in a guest', () => {
    expect(
      findKeybindingConflicts('darwin', { 'sourceControl.sendReviewNotes': ['Mod+R'] })
    ).toContainEqual(
      expect.objectContaining({
        binding: 'Mod+R',
        actionIds: expect.arrayContaining(['browser.reload', 'sourceControl.sendReviewNotes'])
      })
    )
  })
})
