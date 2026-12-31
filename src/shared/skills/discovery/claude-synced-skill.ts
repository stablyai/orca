import { relativePathInsideRoot } from '../../file-access/cross-platform-path'
import type { DiscoveredSkill } from './skills'

/** Claude keeps each claude.ai account's own copies in `.claude/skills/synced/<account>/<name>`. */
export function isClaudeSyncedSkillCopy(
  skill: Pick<DiscoveredSkill, 'providers' | 'rootPath' | 'directoryPath'>
): boolean {
  if (!skill.providers.includes('claude')) {
    return false
  }
  const segments = relativePathInsideRoot(skill.rootPath, skill.directoryPath)?.split('/') ?? []
  return segments.length >= 3 && segments[0] === 'synced'
}
