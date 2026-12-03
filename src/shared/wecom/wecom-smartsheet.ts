export type WecomSmartsheetConfig = {
  url: string
  sheetTitle: string
  titleField: string
  statusField: string
  assigneeField: string
  descriptionField: string
}

export type WecomTaskSettings = {
  wecomSmartsheet?: WecomSmartsheetConfig
}

export type WecomTask = {
  id: string
  title: string
  status: string
  assignee: string
  description: string
  fields: Record<string, string>
}

export type WecomTaskPage = {
  tasks: WecomTask[]
  nextCursor: string | null
}

export type WecomApi = {
  status: () => Promise<{ authorized: boolean }>
  listTasks: (args: { config: WecomSmartsheetConfig; cursor?: string }) => Promise<WecomTaskPage>
}

export function wecomDocumentId(url: string): string {
  const parsed = new URL(url)
  const match = /^\/smartsheet\/([A-Za-z0-9_-]+)\/?$/.exec(parsed.pathname)
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'doc.weixin.qq.com' ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    !match
  ) {
    throw new Error('Enter a WeCom smart sheet link from https://doc.weixin.qq.com/smartsheet/.')
  }
  return match[1]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeWecomConfig(input: unknown): WecomSmartsheetConfig {
  if (!isRecord(input)) {
    throw new Error('WeCom smart sheet configuration is required.')
  }
  const config = {
    url: configText(input.url),
    sheetTitle: configText(input.sheetTitle),
    titleField: configText(input.titleField),
    statusField: configText(input.statusField),
    assigneeField: configText(input.assigneeField),
    descriptionField: configText(input.descriptionField)
  }
  wecomDocumentId(config.url)
  if (!config.sheetTitle || !config.titleField) {
    throw new Error('Sheet name and task title column are required.')
  }
  return config
}

function configText(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  ) {
    throw new Error('Invalid WeCom smart sheet configuration.')
  }
  return value.trim()
}

function cellText(value: unknown, depth = 0): string {
  if (depth > 8 || value == null) {
    return ''
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value
      .map((cell) => cellText(cell, depth + 1))
      .filter(Boolean)
      .join(', ')
  }
  if (isRecord(value)) {
    return cellText(
      value.text ?? value.userName ?? value.name ?? value.title ?? value.value,
      depth + 1
    )
  }
  return ''
}

export function parseWecomTaskPage(page: unknown, config: WecomSmartsheetConfig): WecomTaskPage {
  if (!isRecord(page)) {
    throw new Error('WeCom returned an invalid response.')
  }
  if (page.errcode !== 0) {
    throw new Error(`WeCom request failed (${String(page.errcode ?? 'invalid response')}).`)
  }
  if (page.records !== undefined && !Array.isArray(page.records)) {
    throw new Error('WeCom returned invalid records.')
  }
  const records = Array.isArray(page.records) ? page.records : []
  const tasks = records.map((record: unknown): WecomTask => {
    if (!isRecord(record)) {
      throw new Error('WeCom returned an invalid record.')
    }
    const values = record.fields ?? record.values
    if (typeof record.record_id !== 'string' || !isRecord(values)) {
      throw new Error('WeCom returned an invalid record.')
    }
    const fields = Object.fromEntries(
      Object.entries(values).map(([name, cell]) => [name, cellText(cell)])
    )
    if (!Object.hasOwn(fields, config.titleField)) {
      throw new Error('Task title column was not returned. Check the column name and access.')
    }
    return {
      id: record.record_id,
      title: fields[config.titleField] || 'Untitled task',
      status: Object.hasOwn(fields, config.statusField) ? fields[config.statusField] : '',
      assignee: Object.hasOwn(fields, config.assigneeField) ? fields[config.assigneeField] : '',
      description: Object.hasOwn(fields, config.descriptionField)
        ? fields[config.descriptionField]
        : '',
      fields
    }
  })
  return {
    tasks,
    nextCursor: typeof page.next_cursor === 'string' && page.next_cursor ? page.next_cursor : null
  }
}
