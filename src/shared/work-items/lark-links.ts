export const LARK_GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const origins = new Set([
  'https://applink.feishu.cn',
  'https://applink.larksuite.com',
  'https://applink.larkoffice.com'
])

function appLink(input: string): URL | null {
  const url = URL.parse(input)
  if (
    !url ||
    !origins.has(url.origin) ||
    url.username ||
    url.password ||
    url.searchParams.getAll('guid').length !== 1
  ) {
    return null
  }
  return url
}

export function larkListGuid(value: string): string | null {
  const input = value.trim()
  if (LARK_GUID.test(input)) {
    return input.toLowerCase()
  }
  const url = appLink(input)
  const id = url?.searchParams.get('guid')
  return url?.pathname === '/client/todo/task_list' && id && LARK_GUID.test(id)
    ? id.toLowerCase()
    : null
}

export function larkTaskLink(value: string | undefined, guid: string): string | undefined {
  const url = value && appLink(value)
  if (
    !url ||
    !['/client/todo/detail', '/client/todo/task'].includes(url.pathname) ||
    url.searchParams.get('guid') !== guid ||
    !LARK_GUID.test(guid)
  ) {
    return
  }
  const link = new URL(url.pathname, url.origin)
  link.searchParams.set('guid', guid)
  const number = url.searchParams.get('suite_entity_num')
  if (number && /^t\d+$/.test(number)) {
    link.searchParams.set('suite_entity_num', number)
  }
  return link.href
}
