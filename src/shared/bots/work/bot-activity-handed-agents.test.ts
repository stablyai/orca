import { describe, expect, it } from 'vitest'
import { handedAgentRows } from './bot-activity-handed-agents'

const INSTANCE = '::workspace:550e8400-e29b-41d4-a716-446655440000'

describe('handedAgentRows', () => {
  it.each(['/Users/a/notes', 'C:\\Users\\a\\notes'])(
    "names a folder project's extra workspace at %s by its folder",
    (path) => {
      const [row] = handedAgentRows([
        {
          paneKey: 'tab1:11111111-1111-4111-8111-111111111111',
          worktreeId: `repo1::${path}${INSTANCE}`,
          entry: { state: 'working', prompt: '', stateStartedAt: 1 }
        }
      ])

      expect(row).toMatchObject({ title: 'notes', origin: { kind: 'session', label: 'notes' } })
    }
  )
})
