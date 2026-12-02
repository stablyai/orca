export const DINGTALK_CLI_NAME = 'DingTalk CLI'
export const DINGTALK_CALENDARS_COMMAND = 'orca bot dingtalk calendars' as const

export type DingTalkCliStatus = 'ready' | 'signed-out' | 'missing' | 'failed'

export type DingTalkCalendar = { calendarId: string; summary: string; type: string }
