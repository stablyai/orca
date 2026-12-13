export const botFolderSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isBotHomeFolderName(value: string): boolean {
  return isBotHomeJournalFolderName(value) && botFolderSlug.test(value)
}

// Older moves accepted more names. Keep those journals readable for rollback.
export function isBotHomeJournalFolderName(value: string): boolean {
  return (
    /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)
  )
}
