/** The command a message is when it is that word alone: `!new`, or `/new` where the app lets it through. */
export const directCommandWord = (text: string) =>
  /^[!/]new$/i.test(text.trim()) ? ('new' as const) : null
