import { isSafePluginId } from '../installation/plugin-id-format'

const PREFIX = 'plugin-context:'

export function pluginContextNotice(presentation: string | undefined) {
  if (!presentation?.startsWith(PREFIX) || presentation.length > PREFIX.length + 129) {
    return null
  }
  const [source, event, extra] = presentation.slice(PREFIX.length).split(':')
  return extra === undefined && isSafePluginId(source) && isSafePluginId(event)
    ? { source, event }
    : null
}

export function pluginContextMarker(text: unknown) {
  if (typeof text !== 'string' || !text.startsWith('[orca-context:')) {
    return null
  }
  const match = /^\[orca-context:([a-z0-9-]{1,64}):([a-z0-9-]{1,64})\]\r?\n/.exec(text)
  if (!match || !isSafePluginId(match[1]) || !isSafePluginId(match[2])) {
    return null
  }
  return {
    source: match[1],
    presentation: `${PREFIX}${match[1]}:${match[2]}`,
    marker: match[0],
    only: text === match[0]
  }
}
