export const PENDING_CREATION_PREFIX = 'pending-worktree-creation:'
export const STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX = 'agent-session:'
export const BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX = 'bot-item-comment:'
export const BOT_GROUP_DRAFT_SCOPE_PREFIX = 'bot-group:'
export const COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX = 'commit-message:'
export const REVIEW_TEXT_DRAFT_SCOPE_PREFIX = 'review-text:'
export const REVIEW_COMMENT_DRAFT_SCOPE_PREFIX = 'review-comment:'

/** What is typed on a start page, before there is a chat to own it. */
export const START_PAGE_DRAFT_SCOPE_PREFIX = 'start-page:'
export const EDIT_DRAFT_SCOPE_PREFIX = 'queued-edit:'
export const SETUP_DRAFT_SCOPE_PREFIX = 'agent-setup:'
export const QUESTION_ANSWER_DRAFT_SCOPE_PREFIX = 'question-answer:'
export const APPROVAL_WORDS_DRAFT_SCOPE_PREFIX = 'approval-words:'
export const REPLY_TARGET_DRAFT_SCOPE_PREFIX = 'reply-target:'

// These draft keys share the <tabId>:<UUID> shape of a terminal pane.
const reservedTabIds = new Set(
  [
    PENDING_CREATION_PREFIX,
    STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
    BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
    BOT_GROUP_DRAFT_SCOPE_PREFIX,
    COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX,
    REVIEW_TEXT_DRAFT_SCOPE_PREFIX,
    REVIEW_COMMENT_DRAFT_SCOPE_PREFIX,
    START_PAGE_DRAFT_SCOPE_PREFIX,
    EDIT_DRAFT_SCOPE_PREFIX,
    SETUP_DRAFT_SCOPE_PREFIX,
    QUESTION_ANSWER_DRAFT_SCOPE_PREFIX,
    APPROVAL_WORDS_DRAFT_SCOPE_PREFIX,
    REPLY_TARGET_DRAFT_SCOPE_PREFIX
  ].map((prefix) => prefix.slice(0, -1))
)

export function isReservedDraftTabId(tabId: string): boolean {
  return reservedTabIds.has(tabId)
}

/** Draft scope of the chat composer shown while this creation has no workspace yet. */
export function pendingCreationChatDraftScopeKey(creationId: string): string {
  return `${PENDING_CREATION_PREFIX}${creationId}`
}
