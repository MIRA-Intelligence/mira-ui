# Windows voice test — 2026-12-22

Tested in the local Parallels Windows 11 ARM VM, using Electron 36.9.5 x64
and a Windows-built x64 voice key-state module. UI baseline is `b54b561`,
with the two fixes below; Engine source is `1af9e34`.

The previously installed application was UI `f3cd076` / 0.7.0-rc.1. Its
speech capability endpoint returned 404. The verified test build runs separately
under `%USERPROFILE%\Code\MiraVoiceTest`, with its own UI profile, Engine
workspace and localhost port 18791. The original installation is unchanged.

## Findings and fixes

1. On this English (UK) Windows keyboard layout, right Alt produces AltGr
   (ControlLeft plus AltRight), which the foreground shortcut correctly reserves
   for typing. Windows now defaults to F8. Settings recommends F8 and explains
   the limitation for existing right Alt bindings; saved user bindings are kept.
2. Plain Escape registration does not cancel a global recording while Ctrl and
   Shift remain held. Windows reserves Ctrl+Shift+Escape for Task Manager;
   RegisterHotKey returned error 1409. Cancellation now registers the modified
   chord, falling back to Backspace if unavailable. The HUD displays the actual
   cancel key. All temporary registrations are released after recording.

The Windows shortcut conflict is also documented in
[Microsoft's keyboard shortcut reference](https://support.microsoft.com/en-gb/accessibility/windows/keyboard-shortcuts-in-windows).

## Verified behavior

| Check | Result |
| --- | --- |
| Fresh global voice preference | Off by default |
| Windows native key-state module | Built with Visual Studio; loaded successfully in Electron |
| Actual microphone | `Default - Microphone (High Definition Audio Device)` opened and released successfully |
| Account and speech capabilities | Signed in, eligible, 300000 ms limit returned by live service |
| Click-to-dictate | Live partial text entered the composer; stop retained an editable draft without sending |
| Foreground F8 after fix | Native Windows keydown/keyup recorded; one message sent on release; existing draft preserved |
| Background Ctrl+Shift+Space | One start and one stop over a 4.8-second hold; no focus change while recording; one new chat |
| Completed background task | Real Agent response received; matching chat opened and MIRA gained focus |
| Original draft after background task | Preserved in the original chat |
| Close main window, then cancel recording | Application stayed alive; Backspace produced start/cancel, no stop/send, and no new chat |
| Disable global voice | Same OS key sequence produced no voice events or new chat |

Recognition and task execution used a fixed Chinese speech fixture through
Chromium's audio-capture test input and the real account Gateway/Doubao service.
The fixture contained “请只回复：语音测试成功”; ASR sometimes rendered “只” as “知”.
This verifies transport and interaction, not transcription accuracy. One initial
automation attempt was interrupted before releasing its keys; the looping fixture
therefore produced repeated text during a 32.7-second recording. A subsequent
clean 4.8-second hold produced exactly one start and one stop.

Physical microphone open/close was verified separately, without the audio fixture.
Human speech through the physical microphone, hardware-key presses, x64 Windows
hardware, a fresh installer, and lock/sleep or five-minute exhaustion were not
covered by this VM run.

## Validation and handoff

- 89 targeted unit/component tests passed, including the new F8/AltGr and
  modified cancel-key regression cases.
- TypeScript project checks, Electron production build, and `git diff --check`
  passed. Existing bundle-size/import warnings remain.
- Fixes are in the local `feat/global-voice-shortcut` worktree; not committed or
  pushed by this test task. Engine source is unchanged.
- Desktop shortcut: **MIRA Voice Test b54b561**. It starts the isolated Engine
  when needed and opens the current test UI with a visible build label.
- Final test UI uses the real microphone. Foreground mode is hold-to-talk on F8.
  Global voice is off; enable it in Settings → General to test
  Ctrl+Shift+Space. While holding the chord, use the cancel key shown in the HUD.
- This is an isolated runnable test build, not a newly published installer.

Screenshots and temporary harness files are in `/private/tmp/mira-win-voice` on
the Mac and the corresponding `MiraVoiceTest` directory in the guest.
