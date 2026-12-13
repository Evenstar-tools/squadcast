// 在同版与跨版本测试中使用相同的虚拟屏幕和解码检查。
export function installDisplay() {
  window.captures = 0
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(30)
    const track = stream.getVideoTracks()[0]
    window.lastDisplay = new WeakRef(track)
    // 第二次共享才附加游戏音轨，不让游戏声干扰第一轮麦克风静音检查。
    let tone
    if (++window.captures === 2) {
      const audio = window.testContext ??= new AudioContext()
      const output = audio.createMediaStreamDestination()
      tone = audio.createOscillator()
      tone.frequency.value = 1400
      tone.connect(output)
      tone.start()
      stream.addTrack(output.stream.getAudioTracks()[0])
    }
    let frame = 0
    const timer = setInterval(() => {
      if (track.readyState === 'ended') {
        tone?.stop()
        tone?.disconnect()
        return clearInterval(timer)
      }
      ctx.fillStyle = frame++ % 12 < 6 ? 'red' : 'blue'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }, 40)
    return stream
  }
}

export async function video(page) {
  // 只有动态画面还不够，默认档位曾在本机直连被降到 320 × 180。
  await page.waitForFunction(() => document.querySelector('#screen')?.videoWidth >= 1280)
  // 连续看到两种测试色才算通过，避免把收到空轨或冻帧当作正在播放。
  for (const channel of [0, 2]) {
    await page.waitForFunction(c => {
      const video = document.querySelector('#screen')
      if (!video?.offsetWidth || video.readyState < 2 || video.paused) return false
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(video, 0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[c] > 180
    }, channel, { polling: 60 })
  }
}
