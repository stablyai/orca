export type ReviewThreadAiSendSettings = {
  /** Resolve the selected review threads once an agent accepts them; absent means on. */
  resolveReviewThreadsOnAiSend?: boolean
}

/** Teams that resolve a thread only once its fix is pushed turn this off (#22339). */
export function shouldResolveReviewThreadsOnAiSend(
  settings: ReviewThreadAiSendSettings | null | undefined
): boolean {
  return settings?.resolveReviewThreadsOnAiSend !== false
}
