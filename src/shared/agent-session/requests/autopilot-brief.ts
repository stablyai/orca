export const AUTOPILOT_BRIEF = '[Orca Autopilot · self-contained task v1]\n'

export function isAutopilotBrief(body: {
  blocks: readonly { type: string; text?: string }[]
}): boolean {
  return (
    body.blocks.length === 1 &&
    body.blocks[0].type === 'text' &&
    body.blocks[0].text?.startsWith(AUTOPILOT_BRIEF) === true
  )
}
