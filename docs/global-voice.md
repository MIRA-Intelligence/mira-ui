# Global hold-to-talk

Enable **Settings → General → Global voice shortcut** (off by default).
The default is **⌘⇧Space** on macOS and **Ctrl+Shift+Space** on Windows.
Two alternate chords are available if another application owns the shortcut.
On macOS, grant **Privacy & Security → Input Monitoring** to the installed MIRA
application and restart if macOS requests it. The existing microphone permission,
MIRA account, available credits and speech pricing consent still apply.

Hold the chord to record; release any required key to finish and send to a new
chat. The small recording window does not take focus. While holding the chord,
press the cancel key shown in the recording window: Escape when available, or
Backspace when the OS owns the modified Escape chord (for example, Windows Task
Manager owns Ctrl+Shift+Escape). Closing the main window keeps the application running while this
feature is enabled; quit from the menu bar / system tray to stop it entirely.
Completion, task failure or a request for user confirmation opens the matching
chat. Recognition failures and the five-minute limit retain recognized text as
a draft rather than execute an incomplete instruction. The existing composer's
voice mode and draft are independent of global voice.

Foreground hold-to-talk defaults to **right Option** on macOS and **F8** on
Windows. Windows layouts such as English (UK) turn right Alt into AltGr; Mira
preserves AltGr for typing. Existing saved shortcuts remain unchanged, and
Settings explains how to switch an affected right Alt binding to F8.

## Implementation

- Electron reserves only the selected accelerator. A small Node-API module reads
  the chord's key state during each hold to detect release; no text or keyboard
  event stream is collected. macOS uses Core Graphics; Windows uses User32.
- `GlobalVoiceController` lives at the application root, independent of the
  selected composer. It reuses the existing speech transport, account checks and
  server-side billing. Local audio may buffer during the fresh capability check;
  upload starts only after the price and eligibility are verified.
- New chats are created without switching the current view. Task tracking is
  scoped to the engine, workspace and account; completion selects the originating
  chat. Locking, suspending, disabling, cancellation and context changes release
  the microphone. Only the main window's top-level frame can configure this IPC.
- Build with `npm run build:desktop`. macOS produces universal arm64/x86_64 native
  modules. Windows builds the key-state module with node-gyp, the installed
  Electron headers and a Visual Studio C++ build toolchain. Native modules are
  unpacked from ASAR in both standalone and bundle installers.

## Verification

Automated tests cover registration conflicts, permission checks, key repeat and
release, cancellation, capture before ASR startup, delayed microphone permission,
consent, account/engine changes, background chat creation and completion routing.

Before release, test the installed signed application on each OS: enable the
feature, grant permissions, close its main window, hold the shortcut in another
application, speak and release. Verify the first words, exactly one new chat, no
focus change during recording and the completed response opening automatically.
Also verify Escape, denied permissions, an occupied shortcut, lock/sleep,
insufficient credits and disabling the feature. Windows native execution and a
physical-key/microphone test require the target machine; synthetic Electron
tests do not substitute for those checks.
