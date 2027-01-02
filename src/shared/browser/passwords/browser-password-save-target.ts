import type { BrowserPasswordSavePrompt } from './browser-passwords-types'

export type BrowserPasswordSaveDraft = {
  value: string
  // Frozen at edit time so a later spaced-sibling import cannot hijack an untouched draft.
  resolvedUsername: string
}

export type BrowserPasswordSavePromptTarget =
  | { mode: 'update'; entryId: string; username: string }
  | { mode: 'save'; entryId: null; username: string }

export function createBrowserPasswordSaveDraft(
  prompt: BrowserPasswordSavePrompt
): BrowserPasswordSaveDraft {
  return { value: prompt.username, resolvedUsername: prompt.username }
}

export function resolveBrowserPasswordSaveDraftUsername(
  draftValue: string,
  prompt: BrowserPasswordSavePrompt
): string {
  if (
    draftValue === prompt.username ||
    prompt.savedEntries?.some((entry) => entry.username === draftValue)
  ) {
    return draftValue
  }
  return draftValue.trim()
}

export function resolveBrowserPasswordSaveTarget(
  prompt: BrowserPasswordSavePrompt,
  draft: BrowserPasswordSaveDraft
): BrowserPasswordSavePromptTarget {
  const canEditUsername = prompt.mode === 'save' || Boolean(prompt.usernameEditable)
  if (!canEditUsername) {
    return prompt.targetEntryId
      ? { mode: 'update', entryId: prompt.targetEntryId, username: prompt.username }
      : { mode: 'save', entryId: null, username: prompt.username }
  }
  if (
    draft.resolvedUsername === prompt.username &&
    prompt.mode === 'update' &&
    prompt.targetEntryId
  ) {
    return { mode: 'update', entryId: prompt.targetEntryId, username: prompt.username }
  }
  const matched = prompt.savedEntries?.find((entry) => entry.username === draft.resolvedUsername)
  if (matched) {
    return { mode: 'update', entryId: matched.id, username: matched.username }
  }
  // Match main's trimming rule if a previously matched spaced entry was deleted.
  const fallbackUsername =
    draft.resolvedUsername === prompt.username
      ? draft.resolvedUsername
      : draft.resolvedUsername.trim()
  if (fallbackUsername !== draft.resolvedUsername) {
    const fallbackMatched = prompt.savedEntries?.find(
      (entry) => entry.username === fallbackUsername
    )
    if (fallbackMatched) {
      return { mode: 'update', entryId: fallbackMatched.id, username: fallbackMatched.username }
    }
  }
  return { mode: 'save', entryId: null, username: fallbackUsername }
}

export function isSameBrowserPasswordSaveTarget(
  a: BrowserPasswordSavePromptTarget,
  b: BrowserPasswordSavePromptTarget
): boolean {
  return a.mode === b.mode && a.entryId === b.entryId && a.username === b.username
}
