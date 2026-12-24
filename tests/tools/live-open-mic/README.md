# Open-mic speech harness

Feeds generated speech through Orca's speech host and Live turn-taking at microphone speed, and times what the user would see. It opens no microphone and plays no sound.

```bash
# 1. Speech clips (macOS voices; the text is in speech-clips.json)
node tests/tools/live-open-mic/make-speech-clips.mjs /tmp/orca-live-audio

# 2. Models: one folder per model id, holding the GGUF file the catalog names
#    (src/main/speech/speech-model-gguf-downloads.ts), plus silero-vad-v6.2/.

# 3. On-device models, compared on the same clips
node --import tsx tests/tools/live-open-mic/run-open-mic-speech.ts \
  --models /tmp/orca-live-models --clips /tmp/orca-live-audio

# 4. Cloud path, against a fake endpoint on localhost (no key, nothing leaves the machine)
node --import tsx tests/tools/live-open-mic/run-open-mic-cloud.ts --clips /tmp/orca-live-audio
```

`--model <id>` picks models, `--mode dictation` runs a model's dictation path instead of the open mic, `--language es` sets the language setting, `--json <file>` keeps every event.

Times are from the audio itself: "first text" from the first spoken sample of a clip, "final" and "sent" from its last. The harness runs the speech worker as a child process from source, so the renderer's capture and its two IPC hops are not in these numbers.
