import { expect, it } from 'vitest'
import { connectorAskerPrompt, connectorMessageShown } from './connector-asker-prompt'
import type { ConnectorAsker } from './connectors/connector-cloud-contract'

it('strips the generated prompt wrapper while preserving image-ref blocks on Slack image asks', () => {
  const prompt = connectorAskerPrompt('slack', {
    name: 'Alice',
    userId: 'U1',
    role: 'owner',
    place: { kind: 'public_channel', id: 'C1' },
    context: [],
    text: 'Look at this screenshot\n[image: shot.png, file F0123]'
  }).text

  const shown = connectorMessageShown({
    role: 'user',
    origin: 'connector',
    asker: { source: 'slack' },
    blocks: [
      { type: 'text', text: prompt },
      { type: 'image-ref', path: '/store/shot.png' }
    ]
  })

  expect(shown.blocks).toEqual([
    { type: 'text', text: 'Look at this screenshot\n[image: shot.png, file F0123]' },
    { type: 'image-ref', path: '/store/shot.png' }
  ])
})

it("quotes the thread and anyone else's words, never the owner's own request", () => {
  const asker: ConnectorAsker = {
    userId: 'U1',
    name: 'Owner',
    role: 'owner',
    place: { kind: 'channel', id: 'C1' },
    text: '/plan ship it',
    context: [{ kind: 'earlier', userId: 'U2', name: 'Guest', text: '/compact now' }]
  }
  const quotedText = ({ text, quoted }: ReturnType<typeof connectorAskerPrompt>) =>
    quoted.map(([start, end]) => text.slice(start, end)).join('\n')

  const owner = quotedText(connectorAskerPrompt('slack', asker))
  expect(owner).toContain('/compact now')
  expect(owner).not.toContain('/plan ship it')
  expect(quotedText(connectorAskerPrompt('slack', { ...asker, role: 'member' }))).toContain(
    '/plan ship it'
  )
})
