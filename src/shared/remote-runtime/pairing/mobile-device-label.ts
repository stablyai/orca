const PLACEHOLDER_MOBILE_LABEL = /^(?:Mobile(?: Device)?|Orca Mobile|Quibo Mobile|Unknown)$/i
const DATE_MOBILE_LABEL =
  /^Mobile (?:\p{L}{1,4}\.?\p{Zs}?)?\p{N}+[\p{P}\p{Zs}\p{Cf}年月日년월일]+\p{N}+[\p{P}\p{Zs}\p{Cf}年月日년월일]+\p{N}+[\p{P}\p{Zs}\p{Cf}年月日년월일]*(?:\p{L}{1,3}\.?)?$/u
const GENERIC_DEVICE_TYPE_LABEL = /^(?:iPhone|iPad|Android)$/i

export function isPlaceholderMobileDeviceLabel(label: string): boolean {
  const trimmed = label.trim()
  return (
    trimmed.length === 0 ||
    PLACEHOLDER_MOBILE_LABEL.test(trimmed) ||
    DATE_MOBILE_LABEL.test(trimmed)
  )
}

export function isGenericMobileDeviceLabel(label: string): boolean {
  const trimmed = label.trim()
  return isPlaceholderMobileDeviceLabel(trimmed) || GENERIC_DEVICE_TYPE_LABEL.test(trimmed)
}

/** 0 = placeholder/date, 1 = generic device type (iPhone/iPad/Android), 2 = descriptive name/model. */
export function mobileDeviceLabelSpecificity(label: string): 0 | 1 | 2 {
  const trimmed = label.trim()
  if (isPlaceholderMobileDeviceLabel(trimmed)) {
    return 0
  }
  return GENERIC_DEVICE_TYPE_LABEL.test(trimmed) ? 1 : 2
}
