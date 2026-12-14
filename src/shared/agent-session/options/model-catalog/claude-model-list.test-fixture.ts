export function claudeModelListing(models: unknown[]): string {
  return `${JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', response: { models } }
  })}\n`
}
