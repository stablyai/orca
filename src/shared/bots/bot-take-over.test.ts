import { describe, expect, it } from 'vitest'
import { botTakeOverKickoff } from './bot-take-over'

describe('botTakeOverKickoff', () => {
  it('names the workspace absolute path and tells the bot to use full paths on macOS and Windows path shapes', () => {
    const macKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-1::/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: []
    })
    expect(macKickoff).toContain(
      'Its path is /Users/alex/projects/demo-app; use full paths under it when pointing at its files'
    )

    const winBackslashKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-2::C:\\Users\\alex\\projects\\demo-app', name: 'demo-app' },
      agents: [],
      goal: 'Summarize the latest report.'
    })
    expect(winBackslashKickoff).toContain(
      'Its path is C:\\Users\\alex\\projects\\demo-app; use full paths under it when pointing at its files'
    )

    const winSlashKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-3::C:/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: []
    })
    expect(winSlashKickoff).toContain(
      'Its path is C:/Users/alex/projects/demo-app; use full paths under it when pointing at its files'
    )

    const folderInstanceKickoff = botTakeOverKickoff({
      workspace: {
        id: 'repo-4::/Users/alex/notes::workspace:12345678-1234-1234-1234-123456789abc',
        name: 'notes'
      },
      agents: []
    })
    expect(folderInstanceKickoff).toContain(
      'Its path is /Users/alex/notes; use full paths under it when pointing at its files'
    )

    const trailingSpaceKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-5::/Users/alex/projects/demo-app ', name: 'demo-app' },
      agents: []
    })
    expect(trailingSpaceKickoff).toContain(
      'Its path is /Users/alex/projects/demo-app ; use full paths under it when pointing at its files'
    )
  })
})
