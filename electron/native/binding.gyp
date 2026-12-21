{
  "targets": [{
    "target_name": "voice-key-state",
    "sources": ["voice-key-state.cc"],
    "defines": ["NAPI_VERSION=8"],
    "conditions": [["OS=='win'", {"libraries": ["user32.lib"]}]]
  }]
}
