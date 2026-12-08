export const LOCAL_MODEL_PROVIDER_ICON_IDS = ['tokenswitch', 'luma'] as const

export type LocalModelProviderIconId = (typeof LOCAL_MODEL_PROVIDER_ICON_IDS)[number]
export type LocalModelProviderIcons = Partial<Record<LocalModelProviderIconId, string>>
