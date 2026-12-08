import { expect, it } from 'vitest'
import { normalizeImageTranscriptMessages } from './native-chat-image-transcript-markers'

it('preserves literal code markers when folding a transcript image into its prompt', () => {
  const messages = normalizeImageTranscriptMessages([
    {
      id: 'prompt',
      role: 'user',
      source: 'transcript',
      timestamp: 1,
      blocks: [
        {
          type: 'text',
          text: '[Image #1] Explain `[Image #1]`.\n~~~text\n[Image #1]\n~~~'
        }
      ]
    },
    {
      id: 'source',
      role: 'user',
      source: 'transcript',
      timestamp: 2,
      blocks: [{ type: 'text', text: '[Image: source: /tmp/chart.png]' }]
    }
  ])

  expect(messages.map((message) => message.blocks)).toEqual([
    [
      { type: 'image-ref', path: '/tmp/chart.png' },
      { type: 'text', text: 'Explain `[Image #1]`.\n~~~text\n[Image #1]\n~~~' }
    ]
  ])
})
