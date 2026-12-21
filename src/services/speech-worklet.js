// Box integration resampler: preserves fractional phase across render quanta.
class SpeechPCM extends AudioWorkletProcessor {
  constructor() {
    super()
    this.phase = 0
    this.sum = 0
    this.samples = []
    this.ratio = sampleRate / 16000
    this.done = false
    this.port.onmessage = () => {
      this.done = true
      this.emit()
      this.port.postMessage('flushed')
    }
  }
  emit() {
    if (!this.samples.length) return
    const buffer = new ArrayBuffer(this.samples.length * 2),
      view = new DataView(buffer)
    this.samples.forEach((s, j) => view.setInt16(j * 2, s, true))
    this.port.postMessage(buffer, [buffer])
    this.samples = []
  }
  process(inputs, outputs) {
    if (this.done) return true
    for (const channel of outputs[0] || []) channel.fill(0)
    const channels = inputs[0]
    if (!channels?.length) return true
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0
      for (const c of channels) value += c[i] / channels.length
      let left = 1
      while (left > 1e-8) {
        const take = Math.min(left, this.ratio - this.phase)
        this.sum += value * take
        this.phase += take
        left -= take
        if (this.phase >= this.ratio - 1e-8) {
          const v = Math.max(-1, Math.min(1, this.sum / this.ratio))
          this.samples.push(Math.round(v * (v < 0 ? 32768 : 32767)))
          this.phase = 0
          this.sum = 0
          if (this.samples.length === 1600) this.emit()
        }
      }
    }
    return true
  }
}
registerProcessor('speech-pcm', SpeechPCM)
