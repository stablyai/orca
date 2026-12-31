import { describe, expect, it } from 'vitest'
import { isOriginalFilePath } from './native-chat-text-attachment-references'

const ID = '0b6f2c1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'

describe('isOriginalFilePath', () => {
  it.each([
    '/Users/sam/Desktop/Screen Recording.mov',
    'C:\\Users\\sam\\Videos\\demo.mp4',
    '\\\\server\\share\\demo.mp4',
    '/tmp/demo.mov',
    '/home/sam/orca-drops/demo.mov'
  ])('accepts the file the person chose: %s', (path) => {
    expect(isOriginalFilePath(path)).toBe(true)
  })

  it.each([
    `orca-browser-file:${ID}/demo.mov`,
    `/tmp/orca-paste-1798330061077-${ID}.txt`,
    `C:\\Users\\sam\\AppData\\Local\\Temp\\orca-paste-${ID}\\photo.heic`,
    `/home/sam/.config/orca/native-chat-pastes/notes.txt`,
    '/var/folders/x/T/orca-drops-501/orca-drop-a1B2c3/Screen Recording.mov',
    'C:\\Users\\sam\\AppData\\Local\\Temp\\orca-drops\\orca-drop-a1B2c3\\demo.mov',
    '/var/folders/x/T/TemporaryItems/NSIRD_screencaptureui_a1/Screen Recording.mov',
    '/home/sam/app/.orca/drops/demo.mov',
    'C:\\app\\.orca\\drops\\demo.mov',
    `/home/sam/.orca/agent-session-attachments/${ID}/demo.mov`
  ])('rejects a copy: %s', (path) => {
    expect(isOriginalFilePath(path)).toBe(false)
  })
})
