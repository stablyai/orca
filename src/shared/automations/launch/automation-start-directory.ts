import type { Automation } from '../automation-definition'

export function normalizeAutomationStartDir(value: string | null | undefined): string | null {
  const path = value?.trim().replaceAll('\\', '/') ?? ''
  const parts = path.split('/').filter((part) => part && part !== '.')
  if (
    path.startsWith('/') ||
    path.includes(':') ||
    path.includes('\0') ||
    parts.some((part) => part.trimEnd() === '..')
  ) {
    throw new Error(
      'The automation start folder must be relative to the workspace and cannot contain "..".'
    )
  }
  return parts.join('/') || null
}

export function assertAutomationStartDirTarget(
  automation: Pick<Automation, 'startDir' | 'bot' | 'reuseSession'>
): void {
  if (!automation.startDir) {
    return
  }
  if (automation.bot) {
    throw new Error('An automation start folder is only supported for project automations.')
  }
  if (automation.reuseSession) {
    throw new Error(
      'An automation start folder requires a fresh session. Turn off session reuse first.'
    )
  }
}
