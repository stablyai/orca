export function isJiraDescriptionField(value: unknown): value is string {
  return typeof value === 'string' && (value === 'description' || /^customfield_\d+$/.test(value))
}
