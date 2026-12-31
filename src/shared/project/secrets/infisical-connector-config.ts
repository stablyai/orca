import type { ProjectConfig, ProjectInfisicalConnector } from '../project-config-types'

export function sameInfisicalConnector(
  left: ProjectInfisicalConnector | null | undefined,
  right: ProjectInfisicalConnector | null | undefined
): boolean {
  return (
    left?.enabled === right?.enabled &&
    left?.infisicalProjectId === right?.infisicalProjectId &&
    left?.environment === right?.environment &&
    left?.path === right?.path
  )
}

export function withInfisicalConnector(
  config: ProjectConfig | undefined,
  connector: ProjectInfisicalConnector | null | undefined
): ProjectConfig {
  const secretConnectors = { ...config?.secretConnectors }
  if (connector) {
    secretConnectors.infisical = connector
  } else {
    delete secretConnectors.infisical
  }
  return { ...config, secretConnectors }
}
