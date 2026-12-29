// cmd.exe and reg.exe write to pipes in the OEM code page; these are the OEM pages TextDecoder supports.
// Western pages (437, 850) have no TextDecoder, so their non-ASCII bytes decode as UTF-8 replacement text.
const OEM_CODE_PAGE_ENCODINGS: Record<string, string> = {
  '866': 'ibm866',
  '874': 'windows-874',
  '932': 'shift_jis',
  '936': 'gbk',
  '949': 'euc-kr',
  '950': 'big5',
  '1258': 'windows-1258'
}

export function textDecoderForOemCodePage(codePage: unknown): TextDecoder | null {
  const encoding = typeof codePage === 'string' ? OEM_CODE_PAGE_ENCODINGS[codePage] : undefined
  return encoding ? new TextDecoder(encoding) : null
}
