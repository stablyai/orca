// Share high-churn exclusions across desktop and runtime watchers, and with the renderer that plans which folders to watch, following VS Code's recursive-watch defaults.
// macOS FSEvents excludes only the first 8 entries daemon-side; append new entries at the end.
export const WATCHER_IGNORE_DIRS: string[] = [
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.cache',
  'target',
  '.venv',
  '__pycache__',
  '.dart_tool',
  '.gradle',
  '.turbo',
  '.jj',
  '.pytest_cache',
  '.codegraph',
  '.worktrees'
]
