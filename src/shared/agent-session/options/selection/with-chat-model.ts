/** `options` with the chat's saved model and effort, together: a stale effort may not fit the model. */
export function withChatModel(
  options: Readonly<Record<string, string>> | undefined,
  chat: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const { model: _model, effort: _effort, ...rest } = options ?? {}
  const next: Record<string, string> = {
    ...rest,
    ...(chat?.model ? { model: chat.model } : {}),
    ...(chat?.effort ? { effort: chat.effort } : {})
  }
  return Object.keys(next).length > 0 ? next : undefined
}
