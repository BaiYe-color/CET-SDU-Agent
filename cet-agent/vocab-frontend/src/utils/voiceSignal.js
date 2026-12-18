const MIN_PITCH = 55
const MAX_PITCH = 1000
const BAND_COUNT = 32
const WAVE_SIZE = 256

function pitchDetector(length, sampleRate) {
  const stride = Math.max(1, Math.round(sampleRate / 10000))
  const rate = sampleRate / stride
  const size = Math.floor(Math.min(length, sampleRate * 0.05) / stride)
  const maxLag = Math.min(Math.floor(size * 0.6), Math.ceil(rate / MIN_PITCH))
  const minCorrelation = size < rate * 0.025 ? 0.88 : 0.7
  const signal = new Float32Array(size)
  const correlation = new Float32Array(maxLag + 2)

  return (samples) => {
    let mean = 0
    let energy = 0
    let offset = samples.length - size * stride
    for (let i = 0; i < size; i++) {
      let value = 0
      for (let j = 0; j < stride; j++) value += samples[offset++]
      value /= stride
      signal[i] = value
      mean += value
      energy += value * value
    }
    mean /= size
    if (!(energy / size - mean * mean > 1e-7)) return 0
    let previous = signal[0]
    for (let i = 0; i < size; i++) {
      const current = signal[i]
      const next = signal[i + 1] ?? current
      signal[i] = (previous + 2 * current + next) * 0.25 - mean
      previous = current
    }

    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let product = 0
      let power = 0
      for (let i = lag; i < size; i++) {
        const a = signal[i]
        const b = signal[i - lag]
        product += a * b
        power += a * a + b * b
      }
      correlation[lag] = power > 0 ? (2 * product) / power : 0
    }

    let best = 0
    let period = 0
    let zeroCrossing = 1
    while (zeroCrossing <= maxLag && correlation[zeroCrossing] > 0) zeroCrossing++
    for (let lag = zeroCrossing + 1; lag <= maxLag; lag++) {
      const left = correlation[lag - 1]
      const center = correlation[lag]
      const right = correlation[lag + 1]
      if (center < minCorrelation || center <= left || center < right) continue
      const shift = (0.5 * (left - right)) / (left + right - 2 * center)
      const score = center + 0.25 * (right - left) * shift
      if (score > best + 0.022) {
        best = score
        period = lag + shift
      }
    }
    if (!period) return 0
    const hz = rate / period
    return hz >= MIN_PITCH - 0.1 && hz <= MAX_PITCH + 0.5 ? hz : 0
  }
}

export function detectPitch(samples, sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return 0
  if (!samples || samples.length < Math.max(32, sampleRate * 0.005)) return 0
  return pitchDetector(samples.length, sampleRate)(samples)
}

function envelope(current, target, dt, attack, release) {
  const tau = target > current ? attack : release
  const next = current + (target - current) * (1 - Math.exp(-dt / tau))
  return next < 0.0001 ? 0 : next
}

const strength = (rms) => Math.log1p(72 * Math.min(1, rms)) / Math.log(73)
const fftSize = (rate) => Math.min(16384, Math.max(512, 2 ** Math.ceil(Math.log2(rate * 0.04))))

function createFrame() {
  return {
    level: 0,
    pitch: 0,
    rms: 0,
    db: -120,
    bass: 0,
    middle: 0,
    treble: 0,
    centroid: 0,
    peakHz: 0,
    bands: new Float32Array(BAND_COUNT),
    wave: new Float32Array(WAVE_SIZE),
    waveRate: 0
  }
}

function clearFrame(frame) {
  frame.level = frame.pitch = frame.rms = 0
  frame.bass = frame.middle = frame.treble = frame.centroid = frame.peakHz = 0
  frame.waveRate = 0
  frame.db = -120
  frame.bands.fill(0)
  frame.wave.fill(0)
  return frame
}

function decodedSpectrum(size) {
  const real = new Float32Array(size)
  const imag = new Float32Array(size)
  const window = new Float32Array(size)
  const order = new Uint16Array(size)
  const cos = new Float32Array(size / 2)
  const sin = new Float32Array(size / 2)
  for (let i = 0; i < size; i++) {
    const angle = (2 * Math.PI * i) / size
    window[i] = 0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle)
    order[i] = (order[i >> 1] >> 1) | ((i & 1) * (size / 2))
    if (i < size / 2) {
      cos[i] = Math.cos(angle)
      sin[i] = -Math.sin(angle)
    }
  }
  return (samples, power) => {
    imag.fill(0)
    for (let i = 0; i < size; i++) real[order[i]] = window[i] * samples[i]
    for (let step = 1; step < size; step *= 2) {
      const stride = size / (2 * step)
      for (let start = 0; start < size; start += 2 * step) {
        for (let i = start, k = 0; i < start + step; i++, k += stride) {
          const j = i + step
          const r = cos[k] * real[j] - sin[k] * imag[j]
          const v = sin[k] * real[j] + cos[k] * imag[j]
          real[j] = real[i] - r
          imag[j] = imag[i] - v
          real[i] += r
          imag[i] += v
        }
      }
    }
    for (let i = 0; i < power.length; i++) power[i] = real[i] ** 2 + imag[i] ** 2
  }
}

function createReader(analyser, sampleRate) {
  const size = analyser.fftSize
  const samples = new Float32Array(size)
  const spectrum = new Float32Array(size / 2)
  const fallback = analyser.getFloatFrequencyData ? null : decodedSpectrum(size)
  const measurePitch = pitchDetector(size, sampleRate)
  const width = sampleRate / size
  const firstBin = Math.max(1, Math.round(25 / width))
  const edges = new Uint8Array(spectrum.length)
  const weights = new Float32Array(BAND_COUNT)
  const scale = BAND_COUNT / Math.log((Math.min(11000, sampleRate / 2) + 300) / 325)
  for (let i = firstBin; i < spectrum.length; i++) {
    const band = Math.floor(scale * Math.log((i * width + 300) / 325))
    edges[i] = Math.min(BAND_COUNT - 1, Math.max(0, band))
  }

  const windowSize = Math.min(size, Math.round(sampleRate * 0.025))
  let floor = 0.0005

  return (frame, dt, gain = 1) => {
    analyser.getFloatTimeDomainData(samples)
    clearFrame(frame)
    let mean = 0
    let power = 0
    for (let i = size - windowSize; i < size; i++) {
      mean += samples[i]
      power += samples[i] * samples[i]
    }
    mean /= windowSize
    const rms = gain * Math.sqrt(Math.max(0, power / windowSize - mean * mean)) || 0
    frame.rms = rms
    frame.db = 20 * Math.log10(Math.max(0.000001, rms))
    if (rms < 0.0003) {
      floor = envelope(floor, 0.00035, dt, 0.08, 0.08)
      return rms > 1e-7
    }

    if (fallback) fallback(samples, spectrum)
    else {
      analyser.getFloatFrequencyData(spectrum)
      for (let i = 0; i < spectrum.length; i++) {
        spectrum[i] = Number.isFinite(spectrum[i]) ? 10 ** (spectrum[i] / 10) : 0
      }
    }
    weights.fill(0)
    let strongest = firstBin
    let total = 0
    let weighted = 0
    let bass = 0
    let middle = 0
    let treble = 0
    for (let i = firstBin; i < spectrum.length; i++) {
      const value = spectrum[i]
      const hz = i * width
      if (value > spectrum[strongest]) strongest = i
      if (hz < 250) bass += value
      else if (hz < 2500) middle += value
      else treble += value
      weights[edges[i]] += value
      weighted += hz * value
      total += value
    }

    const pitch = bass + middle > total * 0.002 ? measurePitch(samples) : 0
    const tonal = pitch > 0 || (total > 0 && spectrum[strongest] > 0.09 * total)
    if (!tonal) floor = envelope(floor, Math.min(0.005, rms), dt, 1.15, 0.08)
    const threshold = tonal ? 0.0003 : floor * 1.4
    const gate = Math.min(1, Math.max(0, rms / threshold - 1))
    if (!gate) return true

    frame.level = gate * strength(rms)
    frame.pitch = pitch
    if (total > 0) {
      const norm = frame.level / Math.sqrt(total)
      frame.bass = norm * Math.sqrt(bass)
      frame.middle = norm * Math.sqrt(middle)
      frame.treble = norm * Math.sqrt(treble)
      frame.centroid = weighted / total
      const left = Math.log(spectrum[strongest - 1] || 1e-30)
      const center = Math.log(spectrum[strongest])
      const right = Math.log(spectrum[strongest + 1] || 1e-30)
      const offset = (0.5 * (left - right)) / (left - 2 * center + right) || 0
      frame.peakHz = (strongest + Math.max(-0.5, Math.min(0.5, offset))) * width
      for (let i = 0; i < BAND_COUNT; i++) {
        frame.bands[i] = norm * Math.sqrt(weights[i])
      }
    }

    const frequency = pitch || frame.peakHz || MIN_PITCH
    const waveStride = Math.min(
      Math.floor(size / WAVE_SIZE),
      Math.ceil(sampleRate / ((WAVE_SIZE - 2) * frequency))
    )
    frame.waveRate = sampleRate / waveStride
    const latest = size - WAVE_SIZE * waveStride
    let start = latest
    if (pitch) {
      const earliest = Math.max(0, latest - Math.round(sampleRate / pitch))
      for (let i = latest - 1; i >= earliest; i--) {
        if (samples[i] > samples[start]) start = i
      }
    }
    for (let i = 0; i < WAVE_SIZE; i++) {
      let value = 0
      for (let j = 0; j < waveStride; j++) value += samples[start++]
      frame.wave[i] = Math.max(-1, Math.min(1, (value / waveStride - mean) * gate * gain))
    }
    return true
  }
}

function analyseSource(source, context) {
  const analyser = context.createAnalyser()
  analyser.fftSize = fftSize(context.sampleRate)
  analyser.smoothingTimeConstant = 0
  source.connect(analyser)
  return createReader(analyser, context.sampleRate)
}

function disconnectSource(source) {
  try {
    source?.disconnect()
  } catch {
    return
  }
}

function resumeContext(context) {
  try {
    context.resume?.()?.catch(() => {})
  } catch {
    return
  }
}

export function createVoiceContext() {
  const Context =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : typeof window !== 'undefined' && window.webkitAudioContext
  if (!Context) return null
  try {
    const context = new Context()
    resumeContext(context)
    return context
  } catch {
    return null
  }
}

export function closeVoiceContext(context) {
  try {
    if (context && context.state !== 'closed') context.close()?.catch(() => {})
  } catch {
    return
  }
}

export function createVoiceSignal(stream, context = createVoiceContext()) {
  const frame = createFrame()
  let track, source, analyse
  let terminal = null
  let lastRead = -Infinity
  let lastInput = null

  function silence() {
    lastRead = -Infinity
    lastInput = null
    return clearFrame(frame)
  }

  function release(status) {
    if (terminal) return
    terminal = status
    stream?.removeEventListener?.('inactive', dispose)
    track?.removeEventListener?.('ended', dispose)
    disconnectSource(source)
    closeVoiceContext(context)
    context = track = source = analyse = stream = null
    silence()
  }

  function dispose() {
    if (terminal) terminal = 'ended'
    else release('ended')
  }

  function status() {
    if (terminal) return terminal
    if (stream.active === false || track.readyState === 'ended') {
      dispose()
      return 'ended'
    }
    if (context.state === 'closed') {
      release('unavailable')
      return 'unavailable'
    }
    if (track.muted || track.enabled === false) return 'muted'
    if (context.state === 'suspended' || context.state === 'interrupted') return 'blocked'
    return 'live'
  }

  function read() {
    if (terminal) return frame
    if (status() !== 'live') return silence()
    const now = performance.now()
    const delta = now - lastRead
    if (delta < 8) return frame
    const dt = Number.isFinite(delta) ? Math.min(0.1, delta / 1000) : 1 / 60
    lastRead = now
    try {
      if (analyse(frame, dt) || lastInput === null) lastInput = now
    } catch {
      release('unavailable')
    }
    return frame
  }

  const signal = {
    read,
    dispose,
    get status() {
      const state = status()
      return state === 'live' && lastInput !== null && lastRead - lastInput >= 1500
        ? 'muted'
        : state
    }
  }

  try {
    track = stream
      ?.getAudioTracks()
      .reduce((first, item) => (!first || item.id < first.id ? item : first), null)
    if (stream?.active === false || track?.readyState === 'ended') {
      dispose()
    } else if (!context || !track) {
      release('unavailable')
    } else {
      source = context.createMediaStreamSource(stream)
      analyse = analyseSource(source, context)
      stream.addEventListener?.('inactive', dispose)
      track.addEventListener?.('ended', dispose)
    }
  } catch {
    release('unavailable')
  }
  return signal
}

function pcmReader(audio, media) {
  const rate = audio.sampleRate
  const size = fftSize(rate)
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  return createReader(
    {
      fftSize: size,
      getFloatTimeDomainData(samples) {
        const end = Math.min(audio.length, Math.round(media.currentTime * rate))
        const speed = media.preservesPitch === false ? media.playbackRate : 1
        samples.fill(0)
        for (const channel of channels) {
          for (let i = Math.max(0, size - Math.floor(end / speed)); i < size; i++) {
            const position = end - (size - i) * speed
            const index = Math.floor(position)
            const value = channel[index] || 0
            const delta = (channel[index + 1] ?? value) - value
            samples[i] += (value + (position - index) * delta) / channels.length
          }
        }
      }
    },
    rate
  )
}

export async function measurePitchTrack(audio, signal) {
  const clock = { currentTime: 0 }
  const read = pcmReader(audio, clock)
  const frame = createFrame()
  const step = Math.max(0.012, audio.duration / 1500)
  const points = []
  let boundary = performance.now() + 4
  for (let i = 1; i <= Math.ceil(audio.duration / step); i++) {
    if (signal.aborted) return []
    clock.currentTime = Math.min(i * step, audio.duration)
    read(frame, step)
    points.push({ time: clock.currentTime, pitch: frame.pitch, rms: frame.rms })
    if (performance.now() >= boundary) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      boundary = performance.now() + 4
    }
  }
  return points.map((point, i) => {
    if (!point.pitch) return point
    const near = (other) => other?.pitch && Math.abs(Math.log2(point.pitch / other.pitch)) < 0.32
    if (near(points[i - 1]) || near(points[i + 1])) return point
    return { ...point, pitch: 0 }
  })
}
