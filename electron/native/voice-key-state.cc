#include <node_api.h>
#if defined(__APPLE__)
#include <ApplicationServices/ApplicationServices.h>
#elif defined(_WIN32)
#include <windows.h>
#endif

// No keyboard event stream: read only one of the three supported chords while
// Electron's registered global shortcut is held. Never collect typed text.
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
static napi_value held(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, result;
  int32_t chord = -1;
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  if (count != 1 || napi_get_value_int32(env, arg, &chord) != napi_ok || chord < 0 || chord > 2) {
    napi_throw_type_error(env, nullptr, "Unknown voice shortcut"); return nullptr;
  }
  bool down = false;
#if defined(__APPLE__)
  auto key = [](CGKeyCode code) { return CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, code); };
  const bool shift = key(56) || key(60);
  const bool modifier = chord == 1 ? (key(58) || key(61)) : (key(55) || key(54));
  down = shift && modifier && key(chord == 2 ? 101 : 49);
#elif defined(_WIN32)
  auto key = [](int code) { return (GetAsyncKeyState(code) & 0x8000) != 0; };
  down = key(VK_SHIFT) && key(chord == 1 ? VK_MENU : VK_CONTROL) && key(chord == 2 ? VK_F9 : VK_SPACE);
#endif
  napi_get_boolean(env, down, &result); return result;
}
static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"allowed", nullptr, allowed, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"request", nullptr, request, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"held", nullptr, held, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 3, properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
