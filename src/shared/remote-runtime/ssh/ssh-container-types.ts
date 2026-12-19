export type SshContainerRequest = Pick<SshContainerSummary, 'runtime' | 'id'> & {
  targetId: string
  user: string
  path: string
  install: boolean
}

export type SshContainerSummary = {
  id: string
  name: string
  image: string
  runtime: 'docker' | 'podman'
  status: string
}
