/** One synthesis request: short enough that the first clip comes back quickly. */
export const READ_ALOUD_SEGMENT_MAX_CHARS = 280
/** The most of one reply that is read aloud. */
export const READ_ALOUD_SPOKEN_MAX_CHARS = 12_000
/** The host refuses longer text in one speech.readAloud.synthesize call. */
export const READ_ALOUD_SYNTH_TEXT_MAX_CHARS = 1_000
/**
 * One clip. A segment of spelled-out numbers runs about 400 KB from Kokoro, prose a third of
 * that; base64 of this cap stays well inside the 8 MiB reply a phone accepts.
 */
export const READ_ALOUD_CLIP_MAX_BYTES = 2 * 1024 * 1024
/** Inside the phone's 30 s request deadline, so a slow server fails here first. */
export const READ_ALOUD_SYNTH_TIMEOUT_MS = 20_000
