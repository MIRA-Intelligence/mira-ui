#include <node_api.h>
#include <string>
#if defined(__APPLE__)
#include <ApplicationServices/ApplicationServices.h>
#include <Carbon/Carbon.h>
#elif defined(_WIN32)
#include <windows.h>
#endif

// No keyboard event stream: resolve one registered accelerator at press time,
// then read only its key/modifiers until release. Never collect typed text.
static bool permission() {
#if defined(__APPLE__)
  return CGPreflightListenEventAccess();
#elif defined(_WIN32)
  return true;
#else
  return false;
#endif
}
static napi_value allowed(napi_env env, napi_callback_info) {
  napi_value result; napi_get_boolean(env, permission(), &result); return result;
}
static napi_value request(napi_env env, napi_callback_info) {
#if defined(__APPLE__)
  CGRequestListenEventAccess();
#endif
  napi_value result; napi_get_boolean(env, permission(), &result); return result;
}

static int resolve_key(const std::string& name) {
  int function = 0;
  if (name.size() == 2 && name[0] == 'F' && name[1] >= '1' && name[1] <= '9') function = name[1] - '0';
  if (name.size() == 3 && name[0] == 'F' && name[1] == '1' && name[2] >= '0' && name[2] <= '2') function = 10 + name[2] - '0';
  const bool letter = name.size() == 1 && name[0] >= 'A' && name[0] <= 'Z';
  const bool digit = name.size() == 1 && name[0] >= '0' && name[0] <= '9';
#if defined(__APPLE__)
  static const int functions[] = {122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111};
  if (function) return functions[function - 1];
  if (name == "Space") return 49;
  if (!letter && !digit) return -1;
  // Match Electron's logical accelerator on non-US layouts too. Resolve only
  // once per hold, so a layout switch cannot turn a release into a stuck key.
  TISInputSourceRef source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
  if (!source) return -1;
  CFDataRef data = static_cast<CFDataRef>(TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData));
  int found = -1;
  if (data) {
    const auto* layout = reinterpret_cast<const UCKeyboardLayout*>(CFDataGetBytePtr(data));
    for (UInt32 shift : {0u, static_cast<UInt32>(shiftKey >> 8)}) {
      for (UInt16 code = 0; code < 128; ++code) {
        UInt32 dead = 0; UniChar text[4]; UniCharCount length = 0;
        if (UCKeyTranslate(layout, code, kUCKeyActionDown, shift, LMGetKbdType(),
            kUCKeyTranslateNoDeadKeysMask, &dead, 4, &length, text) != noErr || length != 1) continue;
        UniChar character = text[0];
        if (character >= 'a' && character <= 'z') character -= 'a' - 'A';
        if (character == static_cast<UniChar>(name[0])) { found = code; break; }
      }
      if (found >= 0) break;
    }
  }
  CFRelease(source);
  return found;
#elif defined(_WIN32)
  if (function) return VK_F1 + function - 1;
  if (name == "Space") return VK_SPACE;
  if (letter || digit) return name[0]; // Win32 virtual keys match logical accelerators.
#endif
  return -1;
}
static napi_value resolve(napi_env env, napi_callback_info info) {
  size_t count = 1, length = 0;
  napi_value arg, result; char name[16];
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  if (count != 1 || napi_get_value_string_utf8(env, arg, name, sizeof(name), &length) != napi_ok || length >= sizeof(name) - 1) {
    napi_throw_type_error(env, nullptr, "Invalid voice key"); return nullptr;
  }
  napi_create_int32(env, resolve_key(std::string(name, length)), &result); return result;
}
static napi_value held(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2], result;
  int32_t code = -1, modifiers = -1;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (count != 2 || napi_get_value_int32(env, args[0], &code) != napi_ok ||
      napi_get_value_int32(env, args[1], &modifiers) != napi_ok || code < 0 || code > 255 || modifiers < 0 || modifiers > 15) {
    napi_throw_type_error(env, nullptr, "Invalid voice key state"); return nullptr;
  }
  bool down = false;
  // Modifier mask shared with globalVoiceKeySpec: Shift=1, Ctrl=2, Alt=4, Meta=8.
#if defined(__APPLE__)
  auto key = [](CGKeyCode value) { return CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, value); };
  down = code < 128 && key(static_cast<CGKeyCode>(code)) &&
    (!(modifiers & 1) || key(56) || key(60)) && (!(modifiers & 2) || key(59) || key(62)) &&
    (!(modifiers & 4) || key(58) || key(61)) && (!(modifiers & 8) || key(55) || key(54));
#elif defined(_WIN32)
  auto key = [](int value) { return (GetAsyncKeyState(value) & 0x8000) != 0; };
  down = key(code) && (!(modifiers & 1) || key(VK_SHIFT)) && (!(modifiers & 2) || key(VK_CONTROL)) &&
    (!(modifiers & 4) || key(VK_MENU)) && (!(modifiers & 8) || key(VK_LWIN) || key(VK_RWIN));
#endif
  napi_get_boolean(env, down, &result); return result;
}
static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"allowed", nullptr, allowed, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"request", nullptr, request, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"resolve", nullptr, resolve, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"held", nullptr, held, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 4, properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
