import { describe, expect, it } from 'vitest'
import {
  cloudSessionIdsInCommit,
  cloudSessionUrl,
  parseCloudLaunchOutput,
  QuiboCloudSessionSchema,
  teleportCommand
} from './cloud-session'

const ID = 'session_01AbCdEfGhJkMnPqRsTuVwXy'
const URL = `https://claude.ai/code/${ID}`

describe('parseCloudLaunchOutput', () => {
  it('reads the session from plain, coloured, hyperlinked and launcher-cleaned output', () => {
    const outputs = [
      `Created cloud session\r\nView: ${URL}\r\nResume with: claude --teleport ${ID}\r\n`,
      `\u001b[?25l\u001b[1mView:\u001b[0m \u001b[38;5;153m${URL}\u001b[39m\r\n\u001b[2mResume with: claude --teleport ${ID}\u001b[22m`,
      `View: \u001b]8;;${URL}\u0007${URL}\u001b]8;;\u0007\n`,
      `View: \u001b]8;;${URL}\u001b\\session\u001b]8;;\u001b\\ ${URL}\n`,
      ` View: ;;${URL}\u0007${URL} ;;\u0007\nexit 0`
    ]
    for (const output of outputs) {
      expect(parseCloudLaunchOutput(output)).toEqual({ id: ID, url: URL })
    }
  })

  it('finds nothing without a session, on another site, or only in the quoted prompt', () => {
    const outputs = [
      '',
      'Error: --cloud requires an interactive terminal',
      'View: https://claude.ai/code/',
      `View: https://claude.ai.example.com/code/${ID}`,
      `View: https://example.com/?next=claude.ai/code/${ID}`,
      `> Continue the work from ${URL}\nUpload the local repository? (confirm)`
    ]
    for (const output of outputs) {
      expect(parseCloudLaunchOutput(output)).toBeNull()
    }
  })
})

it('refuses a session id that could change the command or the link', () => {
  expect(teleportCommand(ID)).toBe(`claude --teleport ${ID}`)
  expect(cloudSessionUrl(ID)).toBe(URL)
  for (const id of [
    '',
    ID.slice(8),
    `${ID};id`,
    `${ID} --x`,
    `${ID}\nid`,
    `${ID}$(id)`,
    `../${ID}`
  ]) {
    expect(teleportCommand(id)).toBeNull()
    expect(cloudSessionUrl(id)).toBeNull()
    expect(QuiboCloudSessionSchema.shape.id.safeParse(id).success).toBe(false)
  }
})

it('takes sessions from commit trailers only', () => {
  expect(cloudSessionIdsInCommit(`T-1: Add export\n\nClaude-Session: ${URL}\n`)).toEqual([ID])
  expect(cloudSessionIdsInCommit(`T-1: Follow up on ${URL}`)).toEqual([])
})
