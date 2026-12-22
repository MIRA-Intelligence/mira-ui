# Global hold-to-talk

Enable **Settings → General → Global voice shortcut** (off by default).
The default is **⌘⇧Space** on macOS and **Ctrl+Shift+Space** on Windows.
Two alternate chords and **Custom** are available if another application owns
the shortcut. Choose Custom, press a key combination, release it and **Save**.
Press Escape or click away from the app to cancel key recording. The old binding
stays saved until the new one is successfully registered. Existing preferences
are preserved on upgrade.

Custom global shortcuts support F1–F12 (F12 is reserved on Windows), or Control,
Command (macOS), Alt/Option and Shift with a letter, number, Space or function
key. Modifier-only shortcuts and Fn are not supported. Left and right modifiers
both activate the same global shortcut. System/editing shortcuts, Windows AltGr
combinations and an identical foreground voice binding are rejected. Global
activation is temporarily suspended while recording either voice shortcut;
recording keys never starts a voice task. OS/other-app conflicts are checked on
Save, preserving the previous binding on failure.
On macOS, grant **Privacy & Security → Input Monitoring** to the installed MIRA
application and restart if macOS requests it. The existing microphone permission,
MIRA account, available credits and speech pricing consent still apply.

Hold the chord to record; release any required key to finish and send to a new
chat. The small recording window does not take focus. While holding the chord,
press the cancel key shown in the recording window: Escape when available, or
Backspace when the OS owns the modified Escape chord (for example, Windows Task
Manager owns Ctrl+Shift+Escape). To use the shortcut after closing the window, enable **Keep running after closing the main window**.
Quit MIRA to release the shortcut.
Completion, task failure or a request for user confirmation opens the matching
chat unless **Do not disturb** is enabled. Recognition failures and the five-minute limit retain recognized text as
a draft rather than execute an incomplete instruction. The existing composer's
voice mode and draft are independent of global voice.

Foreground hold-to-talk defaults to **right Option** on macOS and **F8** on
Windows. Windows layouts such as English (UK) turn right Alt into AltGr; Mira
preserves AltGr for typing. Existing saved shortcuts remain unchanged, and
Settings explains how to switch an affected right Alt binding to F8.

## Desktop tray

The macOS menu bar and Windows notification area use the same panel. Left-click
to open it and right-click for common actions. Settings → General has separate
switches for the icon (on by default), background mode (off by default), Do not
disturb and title hiding. Existing global voice users inherit background mode
once. With background mode on and the icon hidden, reopen via the Dock on macOS
or the minimized taskbar window on Windows.

- Quick question starts a new chat with Send or Command/Ctrl+Enter. Esc collapses
  the editor or dismisses the panel. Unsent text stays in memory across panel
  dismissal and temporary disconnects. Changing account, engine or workspace,
  hiding the tray icon or quitting clears it.
- The voice switch temporarily suspends an enabled shortcut until resumed or
  restarted. For initial setup, use the voice settings link.
- Do not disturb suppresses automatic navigation for background text and voice
  tasks, including confirmation requests. It does not dismiss permission dialogs
  or suppress voice setup and recovery. Task rows open the original conversation.
  Review and respond there. Private titles are always hidden.
- Badges use red for capture, grey for offline, orange for waiting or unread
  errors, purple for running and blue for unread results. The panel keeps the
  30 most recent task outcomes for the current session in memory.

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
They also cover custom key recording, cancellation/blur, foreground conflicts,
persisted custom preferences, native key resolution and safe rearming after
editing. `node scripts/test-voice-native.cjs` verifies the built native module
without requesting permission or calling ASR; the Voice native workflow runs
this on macOS and Windows.

Before release, test the installed signed application on each OS: enable the
feature and background mode, grant permissions, close its main window, hold the shortcut in another
application, speak and release. Verify the first words, exactly one new chat, no
focus change during recording and the completed response opening automatically.
Also verify Escape, denied permissions, an occupied shortcut, lock/sleep,
insufficient credits and disabling the feature. Windows native execution and a
physical-key/microphone test require the target machine; synthetic Electron
tests do not substitute for those checks.
