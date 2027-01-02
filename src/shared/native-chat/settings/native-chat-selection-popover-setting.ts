/** Only explicit OFF hides the floating Add to Chat offer on selected text. */
export function nativeChatShowsSelectionPopover(
  settings: { readonly nativeChatShowSelectionPopover?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatShowSelectionPopover !== false
}
