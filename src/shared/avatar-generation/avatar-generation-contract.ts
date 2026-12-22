// Generating an avatar with an image-capable agent the user already has installed and signed in.

/** Agents whose CLI can save a generated image without a prompt, in preference order. */
export const AVATAR_IMAGE_AGENTS = ['codex', 'grok', 'antigravity'] as const
export type AvatarImageAgent = (typeof AVATAR_IMAGE_AGENTS)[number]

/** `checking`: installed, with its sign-in not known yet, so it can't be started. */
export type AvatarImageAgentStatus = {
  agent: AvatarImageAgent
  status: 'ready' | 'signed-out' | 'checking'
}

/** A sign-in check slower than this counts as ready, so it holds up neither the picker nor a run. */
export const ANTIGRAVITY_SIGN_IN_LIMIT_MS = 3_000

/** Installed agents that can make images, in preference order; empty hides Generate. */
export type AvatarGenerationCapability = { agents: AvatarImageAgentStatus[] }

export type AvatarGenerationFailure =
  | 'account-locked'
  | 'account-unreadable'
  | 'unavailable'
  | 'signed-out'
  | 'usage-limit'
  | 'no-image'
  | 'timed-out'
  | 'failed'
  | 'canceled'

export type GeneratedAvatarImage = { mimeType: string; base64: string }

export type AvatarGenerationResult =
  | { ok: true; agent: AvatarImageAgent; image: GeneratedAvatarImage }
  | { ok: false; error: AvatarGenerationFailure; agent?: AvatarImageAgent }

export const MAX_AVATAR_DESCRIPTION_CHARS = 500

export type AvatarGenerationApi = {
  /** Runs only the agents' own quick commands; Antigravity comes back `checking`. */
  capability: () => Promise<AvatarGenerationCapability>
  /** May start keychain helpers, so only an open picker asks. For display: `generate` checks again. */
  antigravitySignIn: () => Promise<'ready' | 'signed-out'>
  generate: (args: {
    requestId: string
    description: string
    agent: AvatarImageAgent
  }) => Promise<AvatarGenerationResult>
  cancel: (args: { requestId: string }) => Promise<void>
}
