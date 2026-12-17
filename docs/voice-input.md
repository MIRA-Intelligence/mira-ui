# Desktop voice input

Main chat/project composers expose a microphone independent of the selected chat model. Signed-out, empty-balance and disallowed sessions use a disabled button with a hover/focus tooltip. Disabled controls do not launch sign-in or microphone access.

On first use (and price change), the user acknowledges cloud processing and billing before granting microphone access. AudioWorklet mixes and resamples to mono 16 kHz PCM16, including a final short packet on manual completion. Capture waits for Gateway readiness and is bounded to five minutes. Only voice controls are used while recording; the existing Agent task's Stop remains available. Original draft and selection are restored on cancellation; nonempty completed transcription replaces the original selection. Interrupted transcription must be explicitly retained or discarded. Session/Engine changes dispose the recorder, preventing stale events from inserting into another draft.

macOS bundle and standalone packages include microphone usage descriptions. Electron restricts microphone permission to its own main frame. Run real microphone tests against the updated Engine and configured Gateway, including Windows/macOS permissions and recovery. Unit tests cannot verify those OS/device behaviors.
