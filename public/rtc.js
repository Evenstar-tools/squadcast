const pingLabel = 'squadcast-ping'
const pingLifetime = 5500
const validDelay = n => Number.isFinite(n) && n >= 0

function selectedPair(report) {
  let selected, nominated, count = 0
  for (const s of report.values()) {
    if (s.type === 'transport' && s.selectedCandidatePairId) {
      const pair = report.get(s.selectedCandidatePairId)
      if (pair && (!pair.state || pair.state === 'succeeded')) return pair
    }
    if (s.type !== 'candidate-pair' || s.state !== 'succeeded') continue
    if (s.selected) selected = s
    if (s.nominated) { nominated = s; count++ }
  }
  // 部分浏览器不提供 transport。多条候选都被提名时不能随意取其中一条。
  return selected || (count === 1 ? nominated : undefined)
}

// 固定每对队友的轨道顺序。换屏、静音或切换分享者都复用原来的连接。
export class Link {
  constructor(id, caller, options) {
    this.id = id
    this.options = options
    this.caller = caller
    this.queue = Promise.resolve()
    this.pendingIce = []
    this.attempts = 0
    this.resetQuality()
    this.streams = {}
    this.audio = {}
    this.slots = ['voice', 'video', 'game']
    const pc = this.pc = new RTCPeerConnection({ iceServers: options.iceServers, bundlePolicy: 'max-bundle' })
    pc.onicecandidate = e => { if (e.candidate) this.send({ ice: e.candidate }) }
    pc.ontrack = e => {
      const key = this.slots[pc.getTransceivers().indexOf(e.transceiver)]
      if (!key) return
      if (this.streams[key]?.getTracks()[0] === e.track) return
      this.detach(key)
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
      if (pc.connectionState === 'connected') {
        this.attempts = 0
        if (pc.signalingState === 'stable') clearTimeout(this.retry)
      } else {
        this.lastPing = this.pendingPing = null
        if (['failed', 'disconnected'].includes(pc.connectionState)) this.retryLater(2500)
      }
      options.refresh()
    }
    if (caller) {
      for (const kind of ['audio', 'video', 'audio']) pc.addTransceiver(kind, { direction: 'sendrecv' })
      // 首次 offer 时一并协商，避免为测延迟再次协商或要求用户开麦。
      try { this.bindPing(pc.createDataChannel(pingLabel, { ordered: false, maxRetransmits: 0 })) } catch {}
      this.work(() => this.offer(false))
    } else {
      pc.ondatachannel = e => this.bindPing(e.channel)
    }
  }

  get ping() {
    if (!this.closed && this.pc.connectionState === 'connected' && this.lastPing &&
        performance.now() - this.lastPing.time < pingLifetime) return this.lastPing.ms
  }
  bindPing(channel) {
    if (this.closed || channel.label !== pingLabel || this.pingChannel) return channel.close()
    this.pingChannel = channel
    this.pingSequence = 0
    channel.onmessage = ({ data }) => {
      if (typeof data !== 'string' || data.length > 12 || channel.readyState !== 'open') return
      if (/^p\d+$/.test(data) && !channel.bufferedAmount) {
        channel.send('r' + data.slice(1))
      } else if (this.pendingPing && data === 'r' + this.pingSequence) {
        // 仅使用本机时钟，忽略丢失后迟到的旧回复。
        const time = performance.now(), elapsed = time - this.pendingPing.time
        this.pendingPing = null
        if (elapsed < pingLifetime) this.lastPing = { time, ms: Math.round(elapsed) }
      }
    }
  }
  samplePing(seconds) {
    if (this.closed || this.pc.connectionState !== 'connected') return
    const time = performance.now()
    if (validDelay(seconds)) {
      this.pendingPing = null
      this.lastPing = { time, ms: Math.round(seconds * 1000) }
      return
    }
    // 仅当浏览器没有传输统计时，在现有统计周期内发送一个短探测包。
    const channel = this.pingChannel
    if (channel?.readyState !== 'open' || channel.bufferedAmount) return
    this.pendingPing = { time }
    channel.send('p' + ++this.pingSequence)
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
  retryLater(delay) {
    clearTimeout(this.retry)
    if (!this.caller || this.closed || this.attempts >= 3) return
    this.retry = setTimeout(() => {
      if (this.pc.connectionState !== 'connected' || this.pc.signalingState !== 'stable') {
        this.work(() => this.offer(true))
      }
    }, delay)
  }
  async offer(restart) {
    if (restart) this.attempts++
    // 信令可能在发出 offer 后中断。优先补发带已收集候选的原 offer。
    if (this.pc.signalingState === 'stable') {
      await this.updateTracks()
      const sdp = await this.pc.createOffer({ iceRestart: restart })
      await this.pc.setLocalDescription(sdp)
    }
    if (this.pc.signalingState === 'have-local-offer') this.send({ sdp: this.pc.localDescription })
    this.retryLater(8000)
  }
  receive(payload) {
    if (payload?.retry && this.caller) return this.reconnect()
    return this.work(async () => {
      const pc = this.pc
      if (payload?.ice) {
        if (!pc.remoteDescription || pc.signalingState === 'have-local-offer') {
          if (this.pendingIce.length < 64) this.pendingIce.push(payload.ice)
        } else await pc.addIceCandidate(payload.ice)
      } else if (payload?.sdp?.type === (this.caller ? 'answer' : 'offer')) {
        if (this.caller && pc.signalingState !== 'have-local-offer') return
        await pc.setRemoteDescription(payload.sdp)
        if (!this.caller) {
          for (const slot of pc.getTransceivers()) slot.direction = 'sendrecv'
          await this.updateTracks()
          const sdp = await pc.createAnswer()
          await pc.setLocalDescription(sdp)
          this.send({ sdp: pc.localDescription })
        }
        // 重连前的过期 ICE 不应阻塞余下候选和码率设置。
        for (const ice of this.pendingIce.splice(0)) await pc.addIceCandidate(ice).catch(() => {})
        if (pc.connectionState === 'connected') clearTimeout(this.retry)
        else this.retryLater(8000)
        this.applied = null
        await this.tune()
      }
    })
  }
  reconnect() {
    if (!this.caller) return this.send({ retry: true })
    if (this.restarting) return this.restarting
    clearTimeout(this.retry)
    this.attempts = 0
    this.restarting = this.work(() => this.offer(true)).finally(() => { this.restarting = null })
    return this.restarting
  }
  async updateTracks() {
    const tracks = this.options.tracks()
    await Promise.all(this.pc.getTransceivers().map(({ sender }, index) => {
      const track = tracks[this.slots[index]] || null
      if (sender.track === track) return
      if (this.slots[index] === 'video') this.resetQuality()
      return sender.replaceTrack(track)
    }))
  }
  sync() {
    // 连续人数、档位和静音变化只排一个任务，执行中有新变化时再读一次。
    if (this.syncing) return this.syncing
    this.syncing = this.work(async () => {
      this.syncing = null
      await this.updateTracks()
      await this.tune()
    })
    return this.syncing
  }
  resetQuality() {
    this.level = this.bad = this.good = 0
    this.applied = this.capKbps = this.previous = this.sourceSize = null
  }
  async tune() {
    if (this.pc.signalingState !== 'stable' || !this.pc.remoteDescription) return
    const video = this.pc.getTransceivers()[1]?.sender
    if (!video?.track) return
    const { width, height, bitrate, fps } = this.options.quality()
    const source = video.track.getSettings()
    this.sourceSize = [source.width, source.height]
    const factor = 0.75 ** this.level
    const maxBitrate = Math.round(bitrate * factor)
    const scale = Math.max(1, (source.width || 0) / width, (source.height || 0) / height)
    const scaleResolutionDownBy = scale / Math.sqrt(factor)
    // Chromium 在带宽估计冷启动时直接保帧可能卡在 180p，确认持续拥堵后再切换。
    const preference = this.level ? 'maintain-framerate' : 'maintain-resolution'
    const key = [maxBitrate, fps, scaleResolutionDownBy, preference].join('/')
    if (this.applied === key) return
    this.capKbps = null
    // 每次重试都要重新取浏览器签发的参数。旧浏览器至少尝试限制码率。
    for (const mode of ['preferred', 'scale', 'bitrate']) {
      const params = video.getParameters()
      if (!params.encodings?.length) return
      const encoding = params.encodings[0]
      encoding.maxBitrate = maxBitrate
      if (mode !== 'bitrate') Object.assign(encoding, { maxFramerate: fps, scaleResolutionDownBy })
      if (mode === 'preferred') params.degradationPreference = preference
      try {
        await video.setParameters(params)
        this.capKbps = Math.round(maxBitrate / 1000)
        this.applied = key
        return
      } catch {
        if (this.closed) return
      }
    }
  }
  speaking() {
    // 直接读接收端的 RTP 音量，避免 Web Audio 长期保留已离房的远端音轨。
    const source = this.voiceReceiver?.getSynchronizationSources?.()[0]
    if (!source || !(source.audioLevel > 0.012)) return false
    const now = source.timestamp > 1e12 ? Date.now() : performance.now()
    return now - source.timestamp < 350
  }
  stats() {
    if (this.closed) return Promise.resolve({})
    this.reading ??= this.collect().finally(() => { this.reading = null })
    return this.reading
  }
  async collect() {
    const sender = this.pc.getTransceivers()[1]?.sender
    const track = sender?.track
    let report
    try { report = await this.pc.getStats() }
    catch {
      if (this.closed) return {}
      this.samplePing()
      return { rtt: this.ping }
    }
    if (this.closed) return {}
    const result = {}
    const pair = selectedPair(report)
    let delay = pair?.currentRoundTripTime
    if (pair) result.relay = [pair.localCandidateId, pair.remoteCandidateId].some(id => report.get(id)?.candidateType === 'relay')
    const available = pair?.availableOutgoingBitrate
    if (sender?.track !== track) return { rtt: this.ping }
    const previous = this.previous
    this.previous = new Map()
    let outgoingLoss, sending = false
    for (const s of report.values()) {
      const sendingVideo = s.type === 'outbound-rtp' && s.kind === 'video' && !!track
      if (!sendingVideo && s.type !== 'inbound-rtp' && s.type !== 'remote-inbound-rtp') continue
      const prev = previous?.get(s.id)
      this.previous.set(s.id, s)
      if (prev && s.timestamp <= prev.timestamp) continue
      const delta = key => s[key] - prev?.[key]
      if (s.type === 'remote-inbound-rtp') {
        if (s.kind === 'video' && !track) continue
        if (!validDelay(delay) && validDelay(s.roundTripTime) &&
            (!prev || delta('roundTripTimeMeasurements') > 0)) delay = s.roundTripTime
        if (s.fractionLost >= 0) {
          const loss = s.fractionLost <= 1 ? s.fractionLost * 100 : s.fractionLost * 100 / 256
          if (s.kind === 'video') outgoingLoss = loss
          result.loss = Math.max(result.loss || 0, Math.round(loss * 10) / 10)
        }
        if (s.jitter != null) result.jitter = Math.max(result.jitter || 0, Math.round(s.jitter * 1000))
        continue
      }
      if (s.type === 'inbound-rtp') {
        const received = delta('packetsReceived')
        const lost = Math.max(0, delta('packetsLost'))
        if (received >= 0 && received + lost > 0) {
          result.loss = Math.max(result.loss || 0, Math.round(lost * 1000 / (received + lost)) / 10)
        }
        if (s.jitter != null && received !== 0) result.jitter = Math.max(result.jitter || 0, Math.round(s.jitter * 1000))
        if (s.kind !== 'video') continue
      }
      const bytes = delta(sendingVideo ? 'bytesSent' : 'bytesReceived')
      if (bytes >= 0) result[sendingVideo ? 'sendKbps' : 'recvKbps'] = Math.round(8 * bytes / delta('timestamp'))
      const frames = delta(sendingVideo ? 'framesEncoded' : 'framesDecoded')
      const elapsed = delta(sendingVideo ? 'totalEncodeTime' : 'totalDecodeTime')
      if (frames > 0 && elapsed >= 0) {
        result[sendingVideo ? 'encodeMs' : 'decodeMs'] = Math.round(elapsed * 10000 / frames) / 10
      }
      if (sendingVideo) {
        sending = bytes > 0
        result.sendFps = s.framesPerSecond
        result.reason = s.qualityLimitationReason
      } else result.fps = s.framesPerSecond
    }
    this.samplePing(delay)
    result.rtt = this.ping
    if (track && this.capKbps != null) {
      // 切换窗口大小时采集尺寸可能变化，按新尺寸重算每位观众的缩放比例。
      const { width, height } = track.getSettings()
      let adjust = width !== this.sourceSize[0] || height !== this.sourceSize[1]
      // 按各条链路独立调节。连续两次受限才降档，连续四次健康才回升。
      if (sending) {
        const congested = outgoingLoss >= 5 || result.reason === 'cpu' ||
          (result.reason === 'bandwidth' && (available == null || available < this.capKbps * 850))
        this.bad = congested ? this.bad + 1 : 0
        this.good = !congested && !(outgoingLoss > 2) ? this.good + 1 : 0
        if ((this.bad >= 2 && this.level < 3) || (this.good >= 4 && this.level > 0)) {
          this.level += congested ? 1 : -1
          this.bad = this.good = 0
          adjust = true
        }
      }
      if (adjust) await this.sync()
      result.capKbps = this.capKbps
    }
    return result
  }
  detach(key) {
    const el = this.audio[key]
    if (el) {
      el.pause()
      el.srcObject = null
      el.remove()
      delete this.audio[key]
    }
    const stream = this.streams[key]
    if (stream) {
      for (const track of stream.getTracks()) {
        track.onunmute = null
        track.stop()
        stream.removeTrack(track)
      }
      delete this.streams[key]
    }
  }
  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.pc.onconnectionstatechange = this.pc.onicecandidate = this.pc.ontrack = this.pc.ondatachannel = null
    if (this.pingChannel) {
      this.pingChannel.onmessage = null
      this.pingChannel.close()
      this.pingChannel = null
    }
    this.pendingPing = this.lastPing = null
    for (const key of this.slots) this.detach(key)
    this.pc.close()
    this.voiceReceiver = null
    this.pendingIce.length = 0
    this.resetQuality()
  }
}
