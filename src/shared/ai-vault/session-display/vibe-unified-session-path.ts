/** Vibe's unified store keeps one folder per session; only a user's own chats have a meta.json. */
export function isVibeUnifiedSessionPath(filePath: string): boolean {
  return /[\\/]unified[\\/][^\\/]+[\\/]meta\.json$/.test(filePath)
}
