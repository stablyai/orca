/** Renderer fills theme/tokens before mounting srcdoc; main cannot know the active presentation values.
 *  Their own module so Orca Mobile can fill them without bundling the shell builder and its hashing. */
export const PANEL_SHELL_TOKENS_PLACEHOLDER = '/*__ORCA_PANEL_TOKENS__*/'
export const PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER = '__ORCA_COLOR_SCHEME__'
