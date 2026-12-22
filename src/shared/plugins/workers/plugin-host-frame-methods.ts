import { PLUGIN_HOST_API, pluginHostMethodsFor } from './plugin-host-api'
import type { PluginHostMethodName } from './plugin-host-api'

/** A frame's methods: user-gesture methods only where Orca can verify the gesture (a guest). */
export function pluginFrameMethodsFor(
  surface: 'panel' | 'editor',
  isolatedGuest: boolean
): PluginHostMethodName[] {
  return pluginHostMethodsFor(surface).filter(
    (name) => isolatedGuest || PLUGIN_HOST_API[name].userActivation !== true
  )
}
