#import <Cocoa/Cocoa.h>
#include <node_api.h>
#include <string>

// App-local monitoring only. Never install a global event tap or collect typed text.
static id monitor = nil;
static id blurObserver = nil;
static napi_threadsafe_function callback = nullptr;
static bool fnDown = false;

static void deliver(napi_env env, napi_value fn, void*, void* raw) {
  auto value = static_cast<std::string*>(raw);
  if (env && fn) {
    napi_value argument, receiver, result;
    napi_create_string_utf8(env, value->c_str(), value->size(), &argument);
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, fn, 1, &argument, &result);
  }
  delete value;
}
static void emit(const char* event) {
  if (!callback) return;
  auto value = new std::string(event);
  if (napi_call_threadsafe_function(callback, value, napi_tsfn_nonblocking) != napi_ok) delete value;
}
static void stop(void*) {
  if (monitor) { [NSEvent removeMonitor:monitor]; monitor = nil; }
  if (blurObserver) { [[NSNotificationCenter defaultCenter] removeObserver:blurObserver]; blurObserver = nil; }
  fnDown = false;
  if (callback) { napi_release_threadsafe_function(callback, napi_tsfn_abort); callback = nullptr; }
}
static napi_value start(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value fn, name, result;
  napi_get_cb_info(env, info, &count, &fn, nullptr, nullptr);
  napi_valuetype type;
  if (!count || napi_typeof(env, fn, &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, nullptr, "Expected event callback"); return nullptr;
  }
  stop(nullptr);
  napi_create_string_utf8(env, "MiraForegroundFn", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, fn, nullptr, name, 32, 1, nullptr, nullptr, nullptr, deliver, &callback) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot observe Fn events"); return nullptr;
  }
  napi_unref_threadsafe_function(env, callback);
  monitor = [NSEvent addLocalMonitorForEventsMatchingMask:(NSEventMaskFlagsChanged | NSEventMaskKeyDown | NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown)
    handler:^NSEvent*(NSEvent* event) {
      if (![NSApp isActive]) return event;
      if (event.type == NSEventTypeFlagsChanged && event.keyCode == 63) {
        bool pressed = (event.modifierFlags & NSEventModifierFlagFunction) != 0;
        if (pressed != fnDown) {
          fnDown = pressed;
          if (pressed && (event.modifierFlags & (NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand | NSEventModifierFlagShift))) emit("chord");
          else emit(pressed ? "down" : "up");
        }
      } else if (fnDown && (event.type != NSEventTypeFlagsChanged || event.keyCode != 63)) emit("chord");
      return event;
    }];
  blurObserver = [[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil usingBlock:^(NSNotification*) {
    fnDown = false; emit("blur");
  }];
  napi_get_boolean(env, monitor != nil, &result);
  return result;
}
static napi_value closeMonitor(napi_env env, napi_callback_info) {
  stop(nullptr); napi_value result; napi_get_undefined(env, &result); return result;
}
static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"start", nullptr, start, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"stop", nullptr, closeMonitor, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 2, properties);
  napi_add_env_cleanup_hook(env, stop, nullptr);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
