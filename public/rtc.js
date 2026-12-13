// 固定每对队友的轨道顺序。换屏、静音或切换分享者都复用原来的连接。
export class Link {
  constructor(id, caller, options) {
    this.id = id
    this.options = options
    this.caller = caller
    this.queue = Promise.resolve()
    this.pendingIce = []
    this.streams = {}
    this.audio = {}
    this.slots = ['voice', 'video', 'game']
    const pc = this.pc = new RTCPeerConnection({ iceServers: options.iceServers, bundlePolicy: 'max-bundle' })
    pc.onicecandidate = e => { if (e.candidate) this.send({ ice: e.candidate }) }
    pc.ontrack = e => {
      const key = this.slots[pc.getTransceivers().indexOf(e.transceiver)]
      if (!key) return
      if (key === 'voice') this.voiceReceiver = e.receiver
      if ('jitterBufferTarget' in e.receiver) {
        try { e.receiver.jitterBufferTarget = key === 'video' ? 0 : 20 } catch {}
      }
      const stream = this.streams[key] = new MediaStream([e.track])
      if (key !== 'video') {
        const el = document.createElement('audio')
        el.autoplay = true
        el.srcObject = stream
        el.muted = true
        this.audio[key] = el
        document.body.append(el)
        el.play().catch(() => {})
      }
      e.track.onunmute = () => options.refresh()
      options.refresh()
    }
    pc.onconnectionstatechange = () => {
      clearTimeout(this.retry)
      if (pc.connectionState === 'connected') this.attempts = 0
      if (['failed', 'disconnected'].includes(pc.connectionState) && caller && (this.attempts || 0) < 3) {
        this.retry = setTimeout(() => this.work(() => this.offer(true)), 2500)
      }
      options.refresh()
    }
    if (caller) {
      for (const kind of ['audio', 'video', 'audio']) pc.addTransceiver(kind, { direction: 'sendrecv' })
      this.work(() => this.offer(false))
    }
  }

  work(fn) {
    this.queue = this.queue.then(() => {
      if (!this.closed) return fn()
    }).catch(error => {
      if (!this.closed) {
        console.warn('媒体连接', error)
        this.options.refresh()
      }
    })
    return this.queue
  }
  send(payload) {
    if (!this.closed) this.options.signal(this.id, payload)
  }
  async offer(restart) {
    if (this.pc.signalingState !== 'stable') return
    if (restart) this.attempts = (this.attempts || 0) + 1
    await this.updateTracks()
    const sdp = await this.pc.createOffer({ iceRestart: restart })
    await this.pc.setLocalDescription(sdp)
    this.send({ sdp })
  }
  receive(payload) {
    this.work(async () => {
      const pc = this.pc
      if (payload?.ice) {
        if (!pc.remoteDescription) this.pendingIce.push(payload.ice)
        else await pc.addIceCandidate(payload.ice)
      } else if (payload?.sdp?.type === (this.caller ? 'answer' : 'offer')) {
        await pc.setRemoteDescription(payload.sdp)
        if (!this.caller) {
          for (const slot of pc.getTransceivers()) slot.direction = 'sendrecv'
          await this.updateTracks()
          const sdp = await pc.createAnswer()
          await pc.setLocalDescription(sdp)
          this.send({ sdp })
        }
        for (const ice of this.pendingIce.splice(0)) await pc.addIceCandidate(ice)
        await this.tune()
      } else if (payload?.retry && this.caller) {
        await this.offer(true)
      }
    })
  }
  reconnect() {
    if (this.caller) this.work(() => this.offer(true))
    else this.send({ retry: true })
  }
  async updateTracks() {
    const tracks = this.options.tracks()
    await Promise.all(this.pc.getTransceivers().map(({ sender }, index) => {
      const track = tracks[this.slots[index]] || null
      if (sender.track !== track) return sender.replaceTrack(track)
    }))
  }
  sync() {
    return this.work(async () => {
      await this.tune()
      await this.updateTracks()
    })
  }
  async tune() {
    if (this.pc.signalingState !== 'stable' || !this.pc.remoteDescription) return
    const video = this.pc.getTransceivers()[1]?.sender
    if (!video || !this.options.tracks().video) return
    const params = video.getParameters()
    if (!params.encodings?.length) return
    const quality = this.options.quality()
    params.encodings[0].maxBitrate = quality.bitrate
    params.degradationPreference = 'maintain-resolution'
    try { await video.setParameters(params) } catch {
      delete params.degradationPreference
      // 不支持码率限制的浏览器仍需正常挂载媒体轨道。
      await video.setParameters(params).catch(() => {})
    }
  }
  speaking() {
    // 直接读接收端的 RTP 音量，避免 Web Audio 长期保留已离房的远端音轨。
    const source = this.voiceReceiver?.getSynchronizationSources?.()[0]
    return !!source && performance.now() - source.timestamp < 350 && source.audioLevel > 0.012
  }
  async stats() {
    const report = await this.pc.getStats()
    const result = {}
    for (const s of report.values()) {
      if (s.type === 'transport' && s.selectedCandidatePairId) {
        const pair = report.get(s.selectedCandidatePairId)
        if (pair?.currentRoundTripTime != null) result.rtt = Math.round(pair.currentRoundTripTime * 1000)
        result.relay = [pair?.localCandidateId, pair?.remoteCandidateId].some(id => report.get(id)?.candidateType === 'relay')
      }
      if (s.type === 'inbound-rtp' && s.kind === 'video') result.fps = s.framesPerSecond
    }
    return result
  }
  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.pc.onconnectionstatechange = this.pc.onicecandidate = this.pc.ontrack = null
    for (const stream of Object.values(this.streams)) {
      for (const track of stream.getTracks()) {
        track.onunmute = null
        track.stop()
        stream.removeTrack(track)
      }
    }
    this.pc.close()
    this.voiceReceiver = null
    for (const el of Object.values(this.audio)) {
      el.pause()
      el.srcObject = null
      el.remove()
    }
    this.audio = {}
    this.streams = {}
  }
}
