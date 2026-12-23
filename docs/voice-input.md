# Desktop voice input

General → Voice input mode applies to normal chats and project main Agent composers. Existing installations keep **Click to dictate** until the user changes this setting. Preferences are saved on this device when Settings is saved.

- **Click to dictate:** click the microphone to begin and again to finish. Partial text replaces the selected range in the draft; final text stays editable and is never sent automatically.
- **Hold to talk:** hold the microphone, or the configured foreground shortcut, then release to send the finalized transcript once. The original draft, selected skills and quoted text are kept. Move outside the microphone before releasing, or press Esc, to cancel.
- The default shortcut is **right Option** on Mac (**right Alt** elsewhere), held for 250 ms. Left Option and ordinary combinations do not activate it. Shortcuts work in the visible main composer while MIRA is in front; they are suspended in Settings, dialogs and other text fields. A focused microphone also supports holding Space. Custom shortcuts and Off are available.
- **Fn / Globe** is available in Mac desktop builds. If it also opens system dictation or emoji, select “Do Nothing” for Fn / Globe in macOS Keyboard settings. The native listener observes only this app, uses no global keyboard hook and forwards only press/release/cancel events.

Losing focus, changing conversation, a connection failure, a changed task target or the five-minute limit keeps recognized text as a draft and never automatically sends it. A second key or mouse gesture cancels a shortcut hold. Confirmation of first-use consent requires a fresh press before recording.

Account login, sufficient credits, cloud speech availability and Engine network policy control eligibility, independently of the chat model. Private chats and private projects also support dictation with an updated Engine. Only the microphone audio is relayed for recognition; the conversation remains private, and its draft, history and files are not included in the speech request. Disabled microphone controls explain the reason on hover or keyboard focus. Cancelling still bills processed audio; interrupted connections trigger bounded settlement checks to refresh the balance. Audio is not persisted by the UI.

First use and price changes require consent to cloud processing and billing. Private dictation has its own consent prompt, even if ordinary dictation is already enabled. Confirming never starts the microphone. Press again to record. If the conversation becomes private during a normal recording, the recording stops. AudioWorklet mixes and resamples to mono 16 kHz PCM16, flushes the last short packet on completion and waits for Gateway readiness before streaming. macOS standalone and bundle packages include microphone usage descriptions; Electron grants microphone permission only to its own main frame.

Browser capture requires trusted HTTPS or localhost. Plain HTTP on a LAN IP disables the microphone with an HTTPS/localhost explanation. Missing microphone or AudioWorklet APIs produce a separate support message. HTTPS deployments also need HTTPS API and WSS endpoints; accepting a certificate warning does not replace configuring browser trust.

The composer starts at 88 px, grows to 240 px, and retains manual resizing. Skills, knowledge, privacy and reasoning effort are below the draft; narrow panels fold knowledge and reasoning into More. One primary button shows Send, Stop or a stopping indicator. While a task runs with a draft present, a secondary Stop task action remains in the task status row. Existing chat steer/queue/interrupt and project routing remain in effect.

Composer tools use icons with hover descriptions. In private mode, the shield also shows a text label when the composer is at least 420 px wide. Skills use the same lightning icon as the top toolbar. The microphone button has a 100 px minimum width and expands for longer labels. Idle tips rotate every eight seconds without changing the composer height. Hovering, recording, stopping a task or hiding the page pauses rotation. Reduced-motion preferences disable the slide animation.

## Building and verification

`npm run build:desktop` builds both the renderer and Electron code. On macOS it also compiles `electron/native/voice-fn.mm` with Xcode Command Line Tools and the `node-api-headers` development dependency. The ABI-stable Node-API module includes arm64 and x86_64 and is unpacked from ASAR by both standalone and bundle packaging. Non-Mac builds skip this module; missing modules disable the Fn option.

Automated tests cover voice eligibility, send-once behavior, draft recovery and isolation, task-target races, shortcut arbitration, preference persistence, billing settlement refresh and native event dispatch. Real-component Electron checks cover wide and narrow layouts and native module lifecycle. Physical keyboard behavior, OS microphone permissions and live ASR need a Mac smoke test; automated checks use simulated speech and do not charge credits.
