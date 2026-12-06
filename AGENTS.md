# Agent handoff

## Start here

- The supported deployment target is Windows 10/11 x64.
- Read `README.md` and `docs/LOCAL_DEPLOYMENT.md` before installing or starting services.
- Use the checked-in scripts. Do not recreate the model server from the upstream Gradio/Flask entry points.
- No machine-specific paths, Python packages, model weights or credentials belong in Git.

## Architecture

- `renderer/renderer.js` captures microphone audio and manages recording, playback and cancellation.
- `src/stt/` runs SenseVoice Small locally through `sherpa-onnx-node` on CPU.
- `src/stt/wake.ts` detects the default Chinese wake word acoustically on CPU; `wake-input.ts` transcribes only the command after a hit. Custom words retain text matching.
- `src/agent.ts` uses the online Claude Agent SDK; speech alone does not require Claude login.
- The agent combines memory and desktop MCP servers with trust mode, risk confirmation and action logging. Preserve all servers and tool policies when merging features.
- `src/memory.ts` stores long-term memory under userData; memory tool handlers must re-check the live enable flag and turn cancellation.
- `src/desktop/` uses an owned Windows helper process. Cancellation, disabling desktop control and request timeouts must stop pending input; tests use fake transports and must not type on the user's desktop.
- `src/tts/` sends text to the local Taffy HTTP service.
- `src/tts/local-service.ts` starts/reuses the configured local model after the window loads; synthesis waits through `ready.ts` with caller-specific cancellation. Cancelling speech does not stop the shared background model.
- `src/greeting.ts` selects local contextual opening lines and saves recent IDs/time in userData `greeting.json`. `greeting-session.ts` and the renderer acknowledge an idle opening before using the normal TTS path; preserve token checks and cancellation so late greetings never interrupt input, recording or replies. Greetings must not call Claude or reset conversation state.
- `scripts/taffy-local-server.py` loads the pinned upstream Taffy generator and BERT once, using CUDA or CPU.
- Default service: `http://127.0.0.1:9880`, health at `/health`, PCM16 WAV at `POST /tts`.

## Deployment sequence

1. Inspect `git status`, Node 22.12+ and Python 3.11 availability. Keep unrelated local changes.
2. `npm ci`.
3. Exit this project's running desktop pet before running setup, because setup updates its voice configuration.
4. `npm run tts:setup` (GPU build), or `npm.cmd run tts:setup -- -CpuOnly`.
5. `npm.cmd run tts:start -- -Background`.
6. Check `/health` for `service: agent-taffy-tts`, `ready: true` and `sample_rate: 44100`.
7. `npm run voice:check` downloads SenseVoice if needed and checks actual local synthesis and recognition.
8. Configure the pet assets and Claude login, then `npm run start:local`.

Run one step at a time and check its exit status. In PowerShell, a failed native command does not automatically stop subsequent commands. When passing flags after `--`, use `npm.cmd` instead of `npm.ps1`.

The standalone `tts:start` command defaults to its standard directory/port; pass explicit options for custom deployments. Setup saves `tts.localService` for desktop auto-start (version, DataDir and device). `-DataDir` changes the TTS installation only, not the app configuration location or SenseVoice directory.

## Data and service lifecycle

- TTS runtime and weights: `%LOCALAPPDATA%\agent-taffy\tts`.
- App configuration: `%APPDATA%\agent-taffy\config.json`.
- SenseVoice model: `%APPDATA%\agent-taffy\models\sensevoice-zh-en-ja-ko-yue-2024-07-17`.
- Setup backs up the existing configuration, selects local Taffy and SenseVoice, and preserves other settings.
- Do not install inference dependencies into the user's global Python environment.
- Reuse a healthy matching service. Never stop an unrelated process merely because it owns the configured port.
- Before stopping a background service, verify its actual listening PID and command line as described in the guide. `server.pid` may identify the Python launcher and can become stale.
- Exiting Electron leaves a separately started background Python service running.

## Validation and changes

- `npm run typecheck`: TypeScript checks.
- `npm test`: offline unit and recording lifecycle regression tests.
- `npm run voice:check`: real model check, no Claude request or real microphone recording.
- `npm run voice:handsfree:check`: real local Taffy/SenseVoice with the renderer's hands-free routing and playback guards; no microphone, Claude request or configuration changes.
- `npm.cmd run voice:wake:check -- --file <PCM16-mono.wav>`: replay actual microphone audio through VAD, acoustic keyword spotting and renderer routing. Use `--expect ignore` for negative samples; synthetic names can be mispronounced and are not a substitute for the user's voice.
- `npm run dist` builds the Windows installer; `npm run verify:package` checks the packaged runtime and its native dependencies. The app bundles only the two start PS1 and two server Python entry points and automatically prepares an already deployed local service; Python/weights/setup scripts remain external.
- Keep local Taffy `fallback: false` unless the user selects another behavior; failure should not silently change the configured voice.
- Preserve cancellation across microphone permission requests, AudioWorklet startup, transcription, new conversations and typed input.
- Hands-free recognition must discard pending audio/results on voice configuration changes and new conversations, and pause through TTS generation, playback and the echo guard after playback stops.
- Keep microphone permission scoped to audio in the pet window.
- Model downloads use pinned revisions and hashes. Preserve their verification and keep model/Python files out of commits.
- After code changes, restart the relevant process; existing Electron/Python processes do not reload source automatically.
- Push to the user-specified branch without force pushes, and verify the remote commit after a successful push.
