import { expect, it } from 'vitest'
import { nativeChatFindSource } from '../../native-chat/find/native-chat-find-text'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'

const separator = '─'.repeat(60)
const banner = [
  '──── From: WORKER (worker) (worker_done) ────',
  'Subject: Re: Re: Build complete',
  '',
  'The checks passed.',
  '',
  '    pnpm build',
  '',
  '[Payload: {"internal":"job-12"}]',
  '[To give this worker more work: orca orchestration send --to dispatch:12]',
  '[This worker was started for item 7. Update it with orca bot item done 7.]',
  separator
].join('\n')
const request = [
  '<USER_REQUEST>',
  '[Orca: your live work now.]',
  '<<<',
  '#7 in progress',
  '>>>',
  '',
  banner,
  '',
  '[Agent mail. Report progress only if needed.]',
  '[Orca: your final message stays in Orca.]',
  '</USER_REQUEST>'
].join('\n')
const metadata = '<ADDITIONAL_METADATA>local time: 10:00</ADDITIONAL_METADATA>'

function message(
  text: string,
  fields?: Partial<AgentJournalRenderItem>,
  body?: Partial<AgentJournalMessageItem>
) {
  return {
    itemId: 'legacy:antigravity:session:step%3A42',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    ...fields,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], ...body }
  } satisfies AgentJournalRenderItem
}

it('projects a quiet mail echo to readable Markdown and gives Find the same text', () => {
  const [row] = projectStructuredItemsToNativeChat([message(`NO_REPLYCP${request}\n${metadata}`)])

  expect(row?.blocks).toEqual([
    { type: 'text', text: 'Re: Build complete\n\nThe checks passed.\n\n    pnpm build' }
  ])
  expect(nativeChatFindSource(row!)).toBe(
    'Re: Build complete\n\nThe checks passed.\n\n    pnpm build'
  )
})

it('projects the real assistant reply after an echoed request and metadata', () => {
  const text = `**NO_REPLYgm**\n\n${request}\n${metadata}\n\nI updated the item.\nNO_REPLY`
  const [row] = projectStructuredItemsToNativeChat([message(text)])

  expect(row?.blocks).toEqual([{ type: 'text', text: 'I updated the item.' }])
})

it.each([
  ['', 'Re: Build complete\n\nFixed parsing of the </USER_REQUEST> tag.\n\n    pnpm build'],
  ['\nI verified the </USER_REQUEST> fix.', 'I verified the </USER_REQUEST> fix.']
])('keeps the outer boundary around a literal request closer (reply: %j)', (reply, expected) => {
  const echoed = request.replace('The checks passed.', 'Fixed parsing of the </USER_REQUEST> tag.')
  const [row] = projectStructuredItemsToNativeChat([message(`${echoed}\n${metadata}${reply}`)])

  expect(row?.blocks).toEqual([{ type: 'text', text: expected }])
})

it.each([
  [
    '```text',
    '```',
    '',
    'Re: Build complete\n\n```text\n────────────────────────────────────────────────────────────\n</USER_REQUEST>\n```\n\n    pnpm build'
  ],
  ['~~~text', '~~~', '\nI checked the report.', 'I checked the report.']
])(
  'keeps the outer request boundary around a fenced log opened with %s',
  (opener, closer, reply, expected) => {
    const log = `${opener}\n${separator}\n</USER_REQUEST>\n${closer}`
    const echoed = request.replace('The checks passed.', log)
    const [row] = projectStructuredItemsToNativeChat([message(`${echoed}\n${metadata}${reply}`)])

    expect(row?.blocks).toEqual([{ type: 'text', text: expected }])
  }
)

it('preserves consecutive mail banners inside an Orca quote fence', () => {
  const quoted = [
    '<<<',
    '──── From: EXAMPLE (status) ────',
    'Subject: Started',
    'Preparing the build.',
    '────────────────────────────────────────────────────────────',
    '',
    '──── From: EXAMPLE (worker_done) ────',
    'Subject: Finished',
    'The build passed.',
    '────────────────────────────────────────────────────────────',
    '>>>'
  ].join('\n')
  const [row] = projectStructuredItemsToNativeChat([
    message(request.replace('The checks passed.', quoted))
  ])

  expect(row?.blocks).toEqual([
    { type: 'text', text: `Re: Build complete\n\n${quoted}\n\n    pnpm build` }
  ])
})

it('recognizes the outer request boundary after an unclosed fence in a report', () => {
  const echoed = request.replace('The checks passed.', '```text\nThe checks passed.')
  const [row] = projectStructuredItemsToNativeChat([message(`${echoed}\n${metadata}`)])

  expect(row?.blocks).toEqual([
    { type: 'text', text: 'Re: Build complete\n\n```text\nThe checks passed.\n\n    pnpm build' }
  ])
})

it('preserves quoted banner lines in the mail body', () => {
  const quoted = [
    'The parser saw these lines:',
    '──── From: EXAMPLE (status) ────',
    'Subject: An example header',
    '────────────────────────────────────────────────────────────',
    '──── From: ANOTHER EXAMPLE (status) ────',
    'No subject line here.',
    'The checks passed.'
  ].join('\n')
  const [row] = projectStructuredItemsToNativeChat([
    message(request.replace('The checks passed.', quoted))
  ])

  expect(row?.blocks).toEqual([
    {
      type: 'text',
      text:
        'Re: Build complete\n\nThe parser saw these lines:\n' +
        '──── From: EXAMPLE (status) ────\nSubject: An example header\n' +
        '────────────────────────────────────────────────────────────\n' +
        '──── From: ANOTHER EXAMPLE (status) ────\nNo subject line here.\n' +
        'The checks passed.\n\n    pnpm build'
    }
  ])
})

it('projects consecutive banners with legacy guidance, multiline payload, and CRLF', () => {
  const secondBanner = [
    '──── From: COORDINATOR (status) ────',
    'Subject: Deployment',
    '[This bounded recovery replay may already have been seen. Use only the action shown below.]',
    '[Supported action: orca orchestration check]',
    'Ready to deploy.',
    '[Payload: {',
    '  "checks": ["passed"]',
    '}]',
    separator
  ].join('\n')
  const text = `<USER_REQUEST>\n${banner}\n\n[Agent mail. Report progress only if needed.]\n\n${secondBanner}\n</USER_REQUEST>\nNO_REPLY`
  const [row] = projectStructuredItemsToNativeChat([message(text.replaceAll('\n', '\r\n'))])

  expect(row?.blocks).toEqual([
    {
      type: 'text',
      text: 'Re: Build complete\n\nThe checks passed.\n\n    pnpm build\n\n---\n\nDeployment\n\nReady to deploy.'
    }
  ])
})

it('recovers the subject and body for display and Find when a legacy import clips metadata', () => {
  const prefix = `${request}\n<ADDITIONAL_METADATA>local time:`
  const clipped = prefix + 'x'.repeat(16 * 1024 - Buffer.byteLength(prefix))
  const [row] = projectStructuredItemsToNativeChat([
    message(`${clipped}\n[Orca: output truncated — 20000 bytes total, digest abcdef123456]`)
  ])

  expect(row?.blocks).toEqual([
    { type: 'text', text: 'Re: Build complete\n\nThe checks passed.\n\n    pnpm build' }
  ])
  expect(nativeChatFindSource(row!)).toBe(
    'Re: Build complete\n\nThe checks passed.\n\n    pnpm build'
  )
})

it('projects the mail summary when multiple quiet-marker lines follow metadata', () => {
  const [row] = projectStructuredItemsToNativeChat([
    message(`${request}\n${metadata}\nNO_REPLYCP\nNO_REPLY`)
  ])

  expect(row?.blocks).toEqual([
    { type: 'text', text: 'Re: Build complete\n\nThe checks passed.\n\n    pnpm build' }
  ])
})

it('omits a quiet echo with an empty subject and body', () => {
  const text = `<USER_REQUEST>\n──── From: WORKER (heartbeat) ────\nSubject: \n${separator}\n</USER_REQUEST>`

  expect(projectStructuredItemsToNativeChat([message(text)])).toEqual([])
})

it.each([
  ['prose quoting an envelope', `Explain ${request}`],
  ['a four-space indented opener', `    ${request}`],
  ['a tab-indented opener', `\n\t${request}`],
  ['a fenced example', `\`\`\`text\n${request}\n\`\`\``],
  ['an unsupported banner type', request.replace('(worker_done)', '(unknown)')],
  ['a banner with no separator', request.replace(separator, '')],
  ['an unclosed request', request.replace('</USER_REQUEST>', '')],
  [
    'prose after the separator inside the request',
    request.replace(separator, `${separator}\nUnrelated prose.`)
  ],
  ['unclosed metadata', `${request}\n<ADDITIONAL_METADATA>local time:`],
  ['a quiet marker followed by ordinary prose', 'NO_REPLYCP\nThe checks passed.']
])('keeps %s as written', (_label, text) => {
  const [row] = projectStructuredItemsToNativeChat([message(text)])

  expect(row?.blocks).toEqual([{ type: 'text', text }])
})

it.each([
  ['a user message', message(request, undefined, { role: 'user' })],
  ['a subagent message', message(request, { agentId: 'child-1' })],
  ['another provider', message(request, { itemId: 'orca:client-message' })],
  ['another legacy agent', message(request, { itemId: 'legacy:codex:session:step%3A42' })],
  ['a non-step item', message(request, { itemId: 'legacy:antigravity:session:item%3A42' })],
  [
    'a presentation override',
    message(request, undefined, {
      blocks: [{ type: 'text', text: request, presentation: 'notice' }]
    })
  ]
] as const)('leaves the message blocks of %s intact', (_label, item) => {
  const [row] = projectStructuredItemsToNativeChat([item])

  expect(row?.blocks).toEqual(item.body.blocks)
})
