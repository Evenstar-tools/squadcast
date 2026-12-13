// 同一模块由房间页面和 AudioWorklet 分别加载，门控不依赖页面定时器。
const processorName = 'squadcast-voice'
const prepared = new WeakMap()

export function prepareVoice(context) {
  if (!prepared.has(context)) {
    const loading = context.audioWorklet.addModule(import.meta.url).catch(error => {
      prepared.delete(context)
      throw error
    })
    prepared.set(context, loading)
  }
  return prepared.get(context)
}

export function thresholdLevel(value) {
  // 0 完全关闭噪声门，1–100 约对应 -60 到 -12 dBFS。
  return value > 0 ? 10 ** ((-60 + 0.48 * Math.min(value, 100)) / 20) : 0
}

function rms(samples) {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

if (typeof registerProcessor === 'function') {
  registerProcessor(processorName, class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'threshold', defaultValue: 0, automationRate: 'k-rate' },
        { name: 'gain', defaultValue: 1, automationRate: 'k-rate' },
        { name: 'enabled', defaultValue: 1, automationRate: 'k-rate' },
      ]
    }
    constructor() {
      super()
      this.hold = this.volume = 0
    }
    process(inputs, outputs, params) {
      const input = inputs[0][0]
      const output = outputs[0][0]
      const enabled = params.enabled[0]
      const gain = params.gain[0]
      if (enabled < 0) return false
      if (!input || !enabled || !gain) {
        this.hold = this.volume = 0
        return true
      }
      const level = rms(input)
      const threshold = params.threshold[0]
      // 已开门时降低约 4 dB 的维持阈值，保留 120 ms 尾音，避免话音边缘反复开关。
      if (level >= threshold * (this.hold ? 0.63 : 1)) this.hold = sampleRate * 0.12
      else this.hold = Math.max(0, this.hold - input.length)
      // 超过约 -12 dBFS 的部分按 4:1 压缩，首音快速打开，尾音缓慢淡出。
      const target = this.hold ? gain * Math.max(1, level * gain / 0.25) ** -0.75 : 0
      const step = (target - this.volume) / Math.max(input.length, sampleRate * (this.hold ? 0.003 : 0.012))
      for (let i = 0; i < input.length; i++) {
        this.volume += step
        const v = input[i] * this.volume
        const excess = Math.abs(v) - 0.8
        output[i] = excess <= 0 ? v : Math.sign(v) * (0.8 + excess / (1 + 5 * excess))
      }
      if (!this.hold && this.volume < 0.0001) this.volume = 0
      return true
    }
  })
}

// 调用方持有原始输入与房间 AudioContext。这里只管理由本次开麦创建的节点和输出轨。
export function createVoice(context, stream, settings = {}) {
  const filter = context.createBiquadFilter()
  filter.type = 'highpass'
  filter.frequency.value = 85
  filter.Q.value = -3
  const meter = context.createAnalyser()
  meter.fftSize = 1024
  const samples = new Float32Array(meter.fftSize)
  const processor = new AudioWorkletNode(context, processorName, {
    channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
  })
  const destination = context.createMediaStreamDestination()
  const [track] = destination.stream.getAudioTracks()
  let source, closed = false
  function close() {
    if (closed) return
    closed = true
    track.enabled = false
    track.stop()
    processor.parameters.get('enabled').value = -1
    processor.port.close()
    source?.disconnect()
    filter.disconnect()
    meter.disconnect()
    processor.disconnect()
  }
  function setEnabled(on) {
    if (closed) return
    track.enabled = !!on
    processor.parameters.get('enabled').value = on ? 1 : 0
  }
  function update({ gain, threshold }) {
    if (closed) return
    if (gain != null) processor.parameters.get('gain').value = Math.max(0, Math.min(200, gain)) / 100
    if (threshold != null) processor.parameters.get('threshold').value = thresholdLevel(threshold)
  }
  function level() {
    if (closed || !track.enabled) return 0
    meter.getFloatTimeDomainData(samples)
    return Math.min(1, rms(samples))
  }
  try {
    destination.channelCount = 1
    update(settings)
    source = context.createMediaStreamSource(stream)
    source.connect(filter).connect(meter).connect(processor).connect(destination)
    return { track, update, setEnabled, level, close }
  } catch (error) {
    close()
    throw error
  }
}
