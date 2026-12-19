export type ShortcutStoryPreview = {
  id: number
  title: string
  url: string
  workspaceSlug: string
  storyType: 'feature' | 'bug' | 'chore'
  stateName: string | null
  /** Shortcut's state types, with backlog folded into unstarted; drives the status color. */
  stateCategory: 'unstarted' | 'started' | 'done'
  archived: boolean
  blocked: boolean
  owners: string[]
  epicName: string | null
  labels: string[]
  estimate: number | null
  tasks: { done: number; total: number }
  pullRequests: {
    title: string
    url: string
    number: number
    state: 'open' | 'merged' | 'closed'
  }[]
  lastComment: { author: string | null; text: string; createdAt: string } | null
}

export type ShortcutStoryPreviewResult =
  | { kind: 'story'; story: ShortcutStoryPreview }
  | { kind: 'not-connected' }
  | { kind: 'not-found' }
  /** The token's workspace differs from the one in the link. */
  | { kind: 'other-workspace' }
  | { kind: 'auth-failed' }
  | { kind: 'failed' }

export type ShortcutConnectionStatus = { connected: boolean }

export type ShortcutConnectResult = { ok: true } | { ok: false; error: 'invalid-token' | 'failed' }
