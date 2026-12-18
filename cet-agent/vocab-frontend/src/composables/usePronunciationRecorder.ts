import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { closeVoiceContext, createVoiceContext, createVoiceSignal } from '../utils/voiceSignal.js'

export interface VoiceFrame {
  level: number
  pitch: number
  rms: number
  db: number
  bass: number
  middle: number
  treble: number
  centroid: number
  peakHz: number
  waveRate: number
  wave: Float32Array
  bands: Float32Array
}

export interface VoiceSignal {
  readonly status: 'live' | 'blocked' | 'muted' | 'unavailable' | 'ended'
  read(): VoiceFrame
  dispose(): void
}

const signalMessages = {
  live: '',
  blocked: '浏览器暂停了声音分析，录音仍在继续。请停止后重新点击录音。',
  muted: '麦克风没有输入，请检查设备是否静音或切换麦克风。',
  unavailable: '当前无法显示声音波形，录音仍在继续。',
  ended: '麦克风连接已中断，录音已停止。'
}

const recorderMessages = {
  unsupported: '录音需要 HTTPS 或 localhost，并使用支持麦克风的浏览器。你也可以上传录音。',
  interrupted: '录音被设备中断，请重录或上传音频。',
  tooShort: '录音太短，请完整读出题目。',
  denied: '麦克风权限未开启，请允许麦克风或上传已有音频。',
  noDevice: '未找到麦克风，请连接设备或上传已有音频。'
}

interface RecorderOptions {
  audioConstraints?: MediaTrackConstraints
  messages?: Partial<typeof recorderMessages>
}

type AcquireStream = (options: MediaStreamConstraints) => Promise<MediaStream>

const limit = 30

async function limitRecording(blob: Blob) {
  const decoder = new OfflineAudioContext(1, 1, 48000)
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer())
  if (audio.duration <= limit) return blob
  const rate = audio.sampleRate
  const length = rate * limit
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const stride = channels.length * 2
  const size = length * stride
  const output = new DataView(new ArrayBuffer(44 + size))
  function tag(at: number, label: string) {
    for (let i = 0; i < label.length; i++) output.setUint8(at + i, label.charCodeAt(i))
  }
  tag(0, 'RIFF')
  output.setUint32(4, 36 + size, true)
  tag(8, 'WAVEfmt ')
  output.setUint32(16, 16, true)
  output.setUint16(20, 1, true)
  output.setUint16(22, channels.length, true)
  output.setUint32(24, rate, true)
  output.setUint32(28, rate * stride, true)
  output.setUint16(32, stride, true)
  output.setUint16(34, 16, true)
  tag(36, 'data')
  output.setUint32(40, size, true)
  let deadline = performance.now() + 6
  for (let i = 0; i < length; i++) {
    for (let k = 0; k < channels.length; k++) {
      const value = Math.max(-32768, Math.min(32767, Math.round(channels[k][i] * 32768)))
      output.setInt16(44 + i * stride + k * 2, value, true)
    }
    if ((i & 65535) === 0 && performance.now() >= deadline && !document.hidden) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      deadline = performance.now() + 6
    }
  }
  return new Blob([output.buffer], { type: 'audio/wav' })
}

export function usePronunciationRecorder(
  onRecording: (blob: Blob) => void,
  config: RecorderOptions | AcquireStream = {}
) {
  const options = typeof config === 'function' ? {} : config
  const acquire: AcquireStream =
    typeof config === 'function'
      ? config
      : (constraints) => navigator.mediaDevices.getUserMedia(constraints)
  const messages = { ...recorderMessages, ...options.messages }
  const state = ref<'idle' | 'requesting' | 'recording' | 'stopping'>('idle')
  const elapsed = ref(0)
  const level = ref(0)
  const pitch = ref(0)
  const signal = shallowRef<VoiceSignal | null>(null)
  const error = ref('')
  let ticket = 0
  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  const recordingStream = computed(() => (state.value === 'recording' ? stream : null))
  let pendingContext: AudioContext | null = null
  let permissionTimer: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  let started = 0
  let wallStart = 0
  let warning = ''
  let disposed = false

  function setWarning(message: string) {
    if (!error.value || error.value === warning) error.value = message
    warning = message
  }

  function release() {
    clearTimeout(permissionTimer)
    clearInterval(timer)
    clearTimeout(deadlineTimer)
    document.removeEventListener('visibilitychange', checkDeadline)
    document.removeEventListener('resume', checkDeadline)
    window.removeEventListener('pageshow', checkDeadline)
    signal.value?.dispose()
    signal.value = null
    closeVoiceContext(pendingContext)
    pendingContext = null
    stream?.getTracks().forEach((track) => {
      track.onended = null
      track.stop()
    })
    stream = null
    level.value = 0
    pitch.value = 0
    setWarning('')
  }

  function cancel() {
    ticket++
    const active = recorder
    recorder = null
    try {
      if (active && active.state !== 'inactive') active.stop()
    } catch {
      if (!disposed) error.value = messages.interrupted
    }
    release()
    state.value = 'idle'
  }

  function interrupted() {
    cancel()
    error.value = messages.interrupted
  }

  function duration() {
    return Math.min(limit, Math.max(performance.now() - started, Date.now() - wallStart) / 1000)
  }

  function checkDeadline() {
    if (state.value === 'recording' && duration() >= limit) stop()
  }

  function stop() {
    if (state.value === 'requesting') return cancel()
    if (state.value !== 'recording' || !recorder) return
    const active = recorder
    state.value = 'stopping'
    elapsed.value = duration()
    try {
      if (active.state !== 'inactive') active.stop()
    } catch {
      interrupted()
      return
    }
    if (recorder === active) release()
  }

  async function start() {
    if (disposed || state.value !== 'idle') return
    error.value = ''
    if (
      !globalThis.isSecureContext ||
      !navigator.mediaDevices?.getUserMedia ||
      !globalThis.MediaRecorder
    ) {
      error.value = messages.unsupported
      return
    }
    state.value = 'requesting'
    const current = ++ticket
    permissionTimer = setTimeout(() => {
      if (current === ticket && state.value === 'requesting') {
        cancel()
        error.value = '尚未获得麦克风授权，请检查浏览器提示后再试。'
      }
    }, 20000)
    try {
      pendingContext = createVoiceContext()
      const acquired = await acquire({
        audio: {
          channelCount: { ideal: 1 },
          echoCancellation: { ideal: false },
          noiseSuppression: { ideal: false },
          autoGainControl: { ideal: false },
          ...options.audioConstraints
        }
      })
      if (disposed || current !== ticket) {
        acquired.getTracks().forEach((track) => track.stop())
        return
      }
      clearTimeout(permissionTimer)
      stream = acquired
      const tracks = acquired.getAudioTracks()
      if (
        !tracks.length ||
        acquired.active === false ||
        tracks.every((track) => track.readyState === 'ended')
      ) {
        interrupted()
        return
      }
      const mimeType = [
        'audio/webm;codecs=opus',
        'audio/mp4',
        'audio/ogg;codecs=opus',
        'audio/webm'
      ].find((type) => MediaRecorder.isTypeSupported?.(type))
      const active = new MediaRecorder(acquired, mimeType ? { mimeType } : undefined)
      recorder = active
      const chunks: Blob[] = []
      const isCurrent = () => current === ticket && recorder === active
      active.ondataavailable = (event) => {
        if (!isCurrent()) return
        if (event.data.size) chunks.push(event.data)
        checkDeadline()
      }
      active.onerror = () => {
        if (isCurrent()) interrupted()
      }
      active.onstop = async () => {
        if (!isCurrent()) return
        if (state.value === 'recording') elapsed.value = duration()
        state.value = 'stopping'
        recorder = null
        release()
        let blob = new Blob(chunks, { type: active.mimeType })
        if (blob.size && elapsed.value >= limit - 0.3) {
          blob = await limitRecording(blob).catch(() => blob)
          if (disposed || current !== ticket) return
        }
        state.value = 'idle'
        if (blob.size && elapsed.value >= 0.25) onRecording(blob)
        else error.value = messages.tooShort
      }
      const ended = () => {
        if (!isCurrent() || state.value !== 'recording') return
        error.value = signalMessages.ended
        stop()
      }
      tracks.forEach((track) => {
        track.onended = ended
      })
      const input = createVoiceSignal(acquired, pendingContext) as VoiceSignal
      pendingContext = null
      signal.value = input
      elapsed.value = 0
      started = performance.now()
      wallStart = Date.now()
      active.start(200)
      if (!isCurrent()) return
      state.value = 'recording'
      deadlineTimer = setTimeout(checkDeadline, limit * 1000)
      document.addEventListener('visibilitychange', checkDeadline)
      document.addEventListener('resume', checkDeadline)
      window.addEventListener('pageshow', checkDeadline)
      timer = setInterval(() => {
        if (!isCurrent() || state.value !== 'recording') return
        elapsed.value = duration()
        if (elapsed.value >= limit) return stop()
        const frame = input.read()
        level.value = frame.level
        pitch.value = frame.pitch
        const status = input.status
        if (status === 'ended') return ended()
        setWarning(signalMessages[status])
      }, 40)
    } catch (caught) {
      if (current !== ticket || disposed) return
      cancel()
      const name = caught instanceof DOMException ? caught.name : ''
      error.value =
        name === 'NotAllowedError'
          ? messages.denied
          : name === 'NotFoundError'
            ? messages.noDevice
            : '无法开始录音，请检查设备后重试。'
    }
  }

  onBeforeUnmount(() => {
    disposed = true
    cancel()
  })
  return {
    state,
    elapsed,
    level,
    pitch,
    stream: recordingStream,
    signal,
    error,
    start,
    stop,
    cancel
  }
}
