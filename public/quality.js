export const profiles = {
  low:    { width: 640,  height: 360,  fps: 24, bitrate: 750000 },
  smooth: { width: 1280, height: 720,  fps: 30, bitrate: 2200000 },
  game:   { width: 1280, height: 720,  fps: 60, bitrate: 4200000 },
  hd:     { width: 1920, height: 1080, fps: 60, bitrate: 8000000 },
}

// 先满足低码率观众，再把剩余预算分给其余观众。每路仍受采集档位约束。
export function allocate(source, viewers, budget) {
  const streams = new Map()
  const requests = viewers.filter(m => m.watch !== 'voice').map(m => {
    const requested = profiles[m.watch] || source
    return { ...m, target: requested.bitrate < source.bitrate ? requested : source }
  }).sort((a, b) => a.target.bitrate - b.target.bitrate)
  for (const [i, { id, watch, target }] of requests.entries()) {
    const bitrate = Math.min(target.bitrate, Math.floor(budget / (requests.length - i)))
    budget -= bitrate
    // 自动档在预算吃紧时主动降低分辨率，手选档位则保留观众选择的目标。
    let format = target
    if (watch === 'auto') {
      if (bitrate < 1200000) format = profiles.low
      else if (bitrate < 5000000 && target.height > 720) format = profiles.game
    }
    streams.set(id, { ...format, bitrate })
  }
  return streams
}
