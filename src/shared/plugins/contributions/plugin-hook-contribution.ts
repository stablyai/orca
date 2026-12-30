import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_ENUM_SINCE_KEY } from '../manifest/plugin-engine-floor-keys'
import {
  pluginFieldDoc,
  PLUGIN_HOOKS_SINCE,
  PLUGIN_ORCHESTRATION_WORKER_START_HOOK_SINCE
} from '../manifest/plugin-schema-field-docs'
export { PLUGIN_HOOK_DENIED_CODE } from './plugin-hook-denied-code'

/** Points where a worker can change or stop what Orca is about to do. Closed set: Orca waits
 *  only on plugins whose manifest lists the hook. */
export const PLUGIN_HOOK_NAMES = [
  'terminal.send',
  'workspace.create.before',
  'workspace.create.after',
  'agent.launch.before',
  'agent.prompt.before',
  'agent.tool.before',
  'agent.tool.after',
  'editor.save.before',
  'orchestration.workerStart.before'
] as const
export const PLUGIN_HOOK_LIMIT = PLUGIN_HOOK_NAMES.length

export type PluginHookName = (typeof PLUGIN_HOOK_NAMES)[number]

/** The release each hook arrived in; engines.orca must cover every one a plugin lists. */
export const PLUGIN_HOOK_SINCE: Record<PluginHookName, string> = {
  'terminal.send': PLUGIN_HOOKS_SINCE,
  'workspace.create.before': PLUGIN_HOOKS_SINCE,
  'workspace.create.after': PLUGIN_HOOKS_SINCE,
  'agent.launch.before': PLUGIN_HOOKS_SINCE,
  'agent.prompt.before': PLUGIN_HOOKS_SINCE,
  'agent.tool.before': PLUGIN_HOOKS_SINCE,
  'agent.tool.after': PLUGIN_HOOKS_SINCE,
  'editor.save.before': PLUGIN_HOOKS_SINCE,
  'orchestration.workerStart.before': PLUGIN_ORCHESTRATION_WORKER_START_HOOK_SINCE
}

export function isPluginHookName(name: string): name is PluginHookName {
  return PLUGIN_HOOK_NAMES.some((hook) => hook === name)
}

export const pluginHookContributionSchema = lazyZodSchema(() =>
  z
    .object({
      event: z.enum(PLUGIN_HOOK_NAMES).meta({
        ...pluginFieldDoc('Hook the worker handles with `orca.hooks.on`.', PLUGIN_HOOKS_SINCE),
        [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_HOOK_SINCE
      }),
      onError: z
        .enum(['pass', 'deny'])
        .optional()
        .meta(
          pluginFieldDoc(
            "What Orca does when this plugin's hook throws, times out, crashes or does not start: `pass` (the default) carries on as if it passed; `deny` refuses the action, naming the plugin, so a guard fails closed. Ignored for hooks that only observe.",
            PLUGIN_HOOKS_SINCE
          )
        )
    })
    .strict()
    .meta({
      id: 'HookContribution',
      description:
        'A hook Orca runs through the worker before (or after) it acts. Requires `main` and the `trusted-worker` execution profile.'
    })
)

export type PluginHookContribution = z.infer<typeof pluginHookContributionSchema>
