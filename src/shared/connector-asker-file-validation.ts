export const isSlackMessageRef = (ref: string): boolean =>
  /^slack:[A-Z0-9]+:[A-Z0-9]+:\d+\.\d+:\d+\.\d+$/.test(ref)

export const isConnectorFileId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id)

export const isConnectorFileType = (type: string | undefined): type is string =>
  type !== undefined && /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/i.test(type)
