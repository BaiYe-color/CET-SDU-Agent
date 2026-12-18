<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Exercise } from '@/api/pronunciation'
import type { VoiceSignal } from '@/composables/usePronunciationRecorder'
import { measurePitchTrack } from '@/utils/voiceSignal.js'

type Point = { time: number; pitch: number; rms: number }
type Track = { points: Point[]; duration: number }
type Side = 'reference' | 'input'
const props = defineProps<{
  exercise: Exercise
  file: Blob | null
  signal: VoiceSignal | null
  recording: boolean
  elapsed: number
  media: HTMLAudioElement | null
  sampleUrl: string
  sampleStart?: number
  sampleEnd?: number
  start: string
  end: string
}>()
const emit = defineEmits<{ seek: [time: number] }>()
const demo = shallowRef<Track>()
const mine = shallowRef<Track>()
const referenceNote = ref('')
const inputNote = ref('')
const inspected = ref<number>()
const player = shallowRef<{ time: number; side: Side }>()
const frame = ref<HTMLElement>()
const width = ref(550)
const bounded = (n: number, max: number) => Math.max(0, Math.min(max, n))
const decimal = (t: number) => Number(t.toFixed(2)).toString()
const sampleOffset = computed(() => Math.max(0, props.sampleStart || 0))

async function loadTrack(source: string | Blob, signal: AbortSignal, from = 0, to?: number) {
  const response =
    typeof source === 'string'
      ? await fetch(source, { signal, credentials: 'same-origin' })
      : source
  if (response instanceof Response && !response.ok) throw new Error()
  const bytes = await response.arrayBuffer()
  if (signal.aborted) return
  const decoder = new OfflineAudioContext(1, 1, 48000)
  const audio = await decoder.decodeAudioData(bytes)
  if (signal.aborted) return
  if (!audio.length || audio.duration > 30.1) throw new Error()
  const start = bounded(Math.round(from * audio.sampleRate), audio.length)
  const end = to ? bounded(Math.round(to * audio.sampleRate), audio.length) : audio.length
  if (end <= start) throw new Error()
  let clip = audio
  if (start || end < audio.length) {
    clip = decoder.createBuffer(audio.numberOfChannels, end - start, audio.sampleRate)
    for (let i = 0; i < audio.numberOfChannels; i++) {
      clip.getChannelData(i).set(audio.getChannelData(i).subarray(start, end))
    }
  }
  const points = await measurePitchTrack(clip, signal)
  if (!signal.aborted) return { points, duration: clip.duration }
}

watch(
  () => [props.exercise.id, props.sampleUrl, sampleOffset.value, props.sampleEnd] as const,
  async ([, url, start, end], _, cleanup) => {
    inspected.value = undefined
    demo.value = undefined
    if (!url) {
      referenceNote.value = '暂无示范曲线。'
      return
    }
    const request = new AbortController()
    cleanup(() => request.abort())
    referenceNote.value = '正在读取示范录音…'
    try {
      const track = await loadTrack(url, request.signal, start, end)
      if (!track) return
      demo.value = track
      referenceNote.value = ''
    } catch {
      if (!request.signal.aborted) referenceNote.value = '暂时无法读取示范曲线，仍可录音。'
    }
  },
  { immediate: true }
)

watch(
  () => [props.recording, props.file] as const,
  async ([recording, file], prior, cleanup) => {
    inspected.value = undefined
    inputNote.value = ''
    if (recording || !file || !prior?.[0]) mine.value = undefined
    if (recording || !file) return
    const request = new AbortController()
    cleanup(() => request.abort())
    inputNote.value = '正在读取录音…'
    try {
      const track = await loadTrack(file, request.signal)
      if (!track) return
      mine.value = track
      inputNote.value = ''
    } catch {
      if (!request.signal.aborted) {
        mine.value = undefined
        inputNote.value = '无法读取录音曲线，请检查文件格式和时长。'
      }
    }
  },
  { immediate: true }
)

watch(
  () => props.elapsed,
  (time) => {
    if (!props.recording || !props.signal) return
    const sample = props.signal.read()
    const active = props.signal.status === 'live'
    const prior = mine.value?.points ?? []
    if (prior.length && prior[prior.length - 1].time >= time) return
    const point = { time, pitch: active ? sample.pitch : 0, rms: active ? sample.rms : 0 }
    mine.value = { points: [...prior, point], duration: time }
    inputNote.value = active ? '' : '暂时没有可测量的麦克风信号。'
  }
)

watch(
  () => props.media,
  (audio, _, cleanup) => {
    player.value = undefined
    if (!audio) return
    let id = 0
    const tick = () => {
      cancelAnimationFrame(id)
      const side = audio.dataset.replay
      if (audio.ended || audio.paused || (side !== 'reference' && side !== 'input')) {
        player.value = undefined
        return
      }
      const time = audio.currentTime - (side === 'reference' ? sampleOffset.value : 0)
      player.value = { side, time: Math.max(0, time) }
      if (!document.hidden) id = requestAnimationFrame(tick)
    }
    const events = ['playing', 'timeupdate', 'seeked', 'pause', 'ended']
    events.forEach((name) => audio.addEventListener(name, tick))
    document.addEventListener('visibilitychange', tick)
    tick()
    cleanup(() => {
      cancelAnimationFrame(id)
      events.forEach((name) => audio.removeEventListener(name, tick))
      document.removeEventListener('visibilitychange', tick)
    })
  },
  { immediate: true }
)

let resize: ResizeObserver | undefined
onMounted(() => {
  if (!frame.value) return
  const update = () => {
    width.value = Math.max(188, Math.round(frame.value?.clientWidth || 550))
  }
  update()
  if (typeof ResizeObserver === 'undefined') return
  resize = new ResizeObserver(update)
  resize.observe(frame.value)
})
onBeforeUnmount(() => resize?.disconnect())

const left = 52
const right = computed(() => width.value - 24)
const span = computed(() => {
  const length = mine.value?.duration || 0
  return Math.max(0.5, demo.value?.duration || 0, props.recording ? Math.ceil(length) : length)
})
const first = computed(() => (props.recording ? 0 : bounded(Number(props.start) || 0, span.value)))
const last = computed(() => {
  const duration = mine.value?.duration || 0
  return props.recording ? duration : bounded(Number(props.end) || duration, duration)
})
const hasSelection = computed(
  () =>
    !props.recording &&
    mine.value &&
    last.value > first.value &&
    (first.value > 0.01 || mine.value.duration - last.value > 0.01)
)
const canSeek = computed(() =>
  Boolean(props.file && mine.value && !props.recording && !inputNote.value)
)
const seekLimit = computed(() => Math.max(0, (mine.value?.duration ?? 0) - 0.04))
const x = (time: number) => left + (right.value - left) * bounded(time / span.value, 1)
const timeline = computed(() =>
  (width.value < 400 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((ratio) => ({
    x: x(span.value * ratio),
    label: decimal(span.value * ratio)
  }))
)
const pitches = (points: Point[]) => points.filter((p) => p.pitch > 0).map((p) => p.pitch)
const scale = computed(() => {
  const values = [...pitches(demo.value?.points || []), ...pitches(mine.value?.points || [])]
  if (!values.length) return { low: 50, step: 75 }
  const min = Math.min(...values)
  const max = Math.max(...values)
  for (const step of [20, 25, 40, 50, 75, 100, 125, 150, 200, 250]) {
    const low =
      Math.max(
        0,
        Math.min(Math.floor((min - 3) / step), Math.round((min + max) / (2 * step)) - 2)
      ) * step
    if (low + 4 * step >= max + 3) return { low, step }
  }
  return { low: 0, step: 250 }
})
const ticks = computed(() =>
  Array.from({ length: 5 }, (_, i) => scale.value.low + i * scale.value.step)
)
const y = (hz: number) => 169 - (35 * (hz - scale.value.low)) / scale.value.step

function paths(side: Side, track: Track) {
  let line = ''
  let bars = ''
  let previous: Point | undefined
  const split = Boolean(demo.value && mine.value)
  const center = split ? (side === 'reference' ? 198 : 229) : 214
  const half = split ? 13 : 26
  const count = Math.max(1, Math.floor((right.value - left) / 3.8))
  const peaks = new Float32Array(count)
  for (const point of track.points) {
    if (point.pitch > 0) {
      const join =
        previous &&
        point.time - previous.time <= 0.09 &&
        Math.abs(Math.log2(point.pitch / previous.pitch)) < 0.5
      line += (join ? 'L' : 'M') + x(point.time).toFixed(2) + ' ' + y(point.pitch).toFixed(2)
      if (!join) line += 'h0.01'
      previous = point
    } else previous = undefined
    const idx = Math.min(count - 1, Math.floor((point.time / span.value) * count))
    peaks[idx] = Math.max(peaks[idx], point.rms)
  }
  peaks.forEach((rms, i) => {
    if (rms < 0.00065) return
    const amp = half * bounded(Math.log1p(100 * rms) / Math.log(46), 1)
    bars +=
      'M' +
      x(((i + 0.5) / count) * span.value).toFixed(2) +
      ' ' +
      (center - amp).toFixed(2) +
      'v' +
      (2 * amp).toFixed(2)
  })
  return { line, bars, center, side }
}

const lines = computed(() => [
  ...(demo.value ? [paths('reference', demo.value)] : []),
  ...(mine.value ? [paths('input', mine.value)] : [])
])
const own = computed(() => props.recording || Boolean(mine.value))
const metrics = computed(() => {
  const track = own.value ? mine.value : demo.value
  const start = own.value ? first.value : 0
  const end = own.value ? last.value : track?.duration || 0
  const values = pitches(track?.points.filter((p) => p.time >= start && p.time <= end) || [])
  const low = Math.round(Math.min(...values))
  const high = Math.round(Math.max(...values))
  const range = low === high ? String(low) : low + '–' + high
  return {
    range: values.length ? range : '—',
    final: values.length ? Math.round(values[values.length - 1]) : '—',
    duration: end > start ? (end - start).toFixed(2) : '—'
  }
})

const cursor = computed(() => {
  if (props.recording && inputNote.value) return
  const side = player.value?.side || (own.value ? 'input' : 'reference')
  const track = side === 'input' ? mine.value : demo.value
  const time = props.recording ? props.elapsed : (player.value?.time ?? inspected.value)
  if (!track || time == null || time > track.duration + 0.01) return
  let lo = 0
  let hi = track.points.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (track.points[mid].time < time) lo = mid + 1
    else hi = mid
  }
  const before = track.points[lo - 1]
  const after = track.points[lo]
  const point = before && (!after || time - before.time < after.time - time) ? before : after
  if (!point || Math.abs(point.time - time) > 0.06) return
  return {
    side,
    time,
    hz: Math.round(point.pitch),
    db: point.rms > 0.000001 ? Math.round(20 * Math.log10(point.rms)) : null
  }
})

const note = computed(() => {
  if (inputNote.value) return inputNote.value
  if (props.recording) return '正在采集声音'
  if (mine.value && metrics.value.range === '—')
    return '这段录音没有稳定的音高。可以靠近麦克风再读一次。'
  return referenceNote.value
})
function timeAt(event: MouseEvent) {
  const box = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const fraction =
    (((event.clientX - box.left) / box.width) * width.value - left) / (right.value - left)
  return bounded(fraction * span.value, mine.value?.duration || span.value)
}
function inspect(event: PointerEvent) {
  if (event.pointerType === 'mouse' && !props.recording) inspected.value = timeAt(event)
}
function listen(time: number) {
  if (canSeek.value) {
    inspected.value = bounded(time, seekLimit.value)
    emit('seek', inspected.value)
  }
}
function keyboard(event: KeyboardEvent) {
  if (!canSeek.value) return
  const t = inspected.value ?? player.value?.time ?? first.value
  if (event.key === 'Enter' || event.key === ' ') listen(t)
  else if (event.key === 'Home') inspected.value = 0
  else if (event.key === 'End') inspected.value = seekLimit.value
  else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    inspected.value = bounded(t + (event.key === 'ArrowRight' ? 0.1 : -0.1), seekLimit.value)
  } else return
  event.preventDefault()
}
</script>

<template>
  <section class="live-pitch-panel" aria-label="发音曲线">
    <div class="pitch-top">
      <h2>音高与音量</h2>
      <div class="pitch-legend">
        <span v-if="demo" class="reference"><i />{{ sampleUrl.includes('/practices/') ? '个人参照' : '示范' }}</span>
        <span v-if="own" class="input"><i />我的录音</span>
      </div>
    </div>
    <div ref="frame" class="pitch-plot">
      <svg
        v-if="lines.length"
        :viewBox="'0 0 ' + width + ' 280'"
        :class="{ playable: canSeek }"
        :role="canSeek ? 'slider' : 'img'"
        :tabindex="canSeek ? 0 : undefined"
        :aria-valuemin="canSeek ? 0 : undefined"
        :aria-valuemax="canSeek ? mine?.duration : undefined"
        :aria-valuenow="
          canSeek ? bounded(cursor?.side === 'input' ? cursor.time : first, seekLimit) : undefined
        "
        :aria-label="
          canSeek ? '用左右键选择录音时间，回车播放' : '音高曲线与音量变化，横轴为实际时间'
        "
        @pointermove="inspect"
        @pointerleave="inspected = undefined"
        @click="listen(timeAt($event))"
        @focus="inspected = first"
        @blur="inspected = undefined"
        @keydown="keyboard"
      >
        <g class="pitch-axis">
          <path
            v-for="tick in timeline"
            :key="tick.label"
            :d="'M' + tick.x + ' 29V246'"
            class="vertical"
          />
          <path v-for="hz in ticks" :key="hz" :d="'M' + left + ' ' + y(hz) + 'H' + right" />
          <text :x="left - 10" y="14" text-anchor="end">Hz</text>
          <text v-for="hz in ticks" :key="'h' + hz" :x="left - 10" :y="y(hz) + 5" text-anchor="end">
            {{ hz }}
          </text>
          <text :x="left - 10" y="219" text-anchor="end">音量</text>
          <text :x="left - 10" y="271" text-anchor="end">秒</text>
          <text
            v-for="tick in timeline"
            :key="'t' + tick.label"
            :x="tick.x"
            y="271"
            text-anchor="middle"
          >
            {{ tick.label }}
          </text>
        </g>
        <g v-if="hasSelection" class="pitch-selection">
          <rect :x="x(first)" y="24" :width="x(last) - x(first)" height="223" rx="5" />
          <path :d="'M' + x(first) + ' 24V247M' + x(last) + ' 24V247'" />
        </g>
        <g v-for="row in lines" :key="row.side" :class="['pitch-trace', row.side]">
          <path :d="'M' + left + ' ' + row.center + 'H' + right" class="baseline" />
          <path :d="row.bars" class="pitch-bars" />
          <path :d="row.line" class="pitch-curve" />
        </g>
        <g v-if="cursor" :class="['pitch-marker', cursor.side]">
          <path :d="'M' + x(cursor.time) + ' 21V248'" />
          <circle v-if="cursor.hz" :cx="x(cursor.time)" :cy="y(cursor.hz)" r="5.5" />
        </g>
      </svg>
      <div v-else class="pitch-empty" role="status">
        {{ referenceNote || inputNote || '录音后可在这里查看音高与音量。' }}
      </div>
    </div>
    <div v-if="lines.length && (cursor || note)" class="pitch-caption" aria-live="off">
      <div v-if="cursor" :class="['pitch-readout', cursor.side]">
        <b>{{ cursor.side === 'input' ? '我' : '示范' }}</b>
        <span>{{ cursor.time.toFixed(2) }} 秒</span>
        <span>{{ cursor.hz || '—' }} Hz</span>
        <span>{{ cursor.db ?? '—' }} dBFS</span>
      </div>
      <span v-else>{{ note }}</span>
    </div>
    <dl v-if="lines.length" class="pitch-metrics">
      <div>
        <dt>{{ own ? '我的音高' : '示范音高' }}</dt>
        <dd>{{ metrics.range }} <span>Hz</span></dd>
      </div>
      <div>
        <dt>{{ recording ? '最近音高' : '末尾音高' }}</dt>
        <dd>{{ metrics.final }} <span>Hz</span></dd>
      </div>
      <div>
        <dt>{{ hasSelection ? '选区时长' : own ? '录音时长' : '示范时长' }}</dt>
        <dd>{{ metrics.duration }} <span>秒</span></dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.live-pitch-panel {
  --pitch-demo: var(--desk-accent, #185d55);
  --pitch-mine: var(--desk-em, #b4521e);
  --pitch-paper: var(--desk-paper, #fffcf5);
  --pitch-rule: var(--desk-line, #ddd6c8);
  --pitch-faint: color-mix(in srgb, var(--pitch-rule) 78%, transparent);
  --pitch-muted: var(--desk-hint, #675f52);
  --pitch-text: var(--desk-ink, #282a23);
  box-sizing: border-box;
  container-type: inline-size;
  min-width: 0;
  width: 100%;
  padding: var(--desk-inset, 22px);
  background: var(--pitch-paper);
  color: var(--pitch-text);
  border: 1px solid var(--pitch-rule);
  border-radius: var(--rl-panel-radius, 15px);
  font-size: 16px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.pitch-top,
.pitch-legend,
.pitch-legend span,
.pitch-readout {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.pitch-top {
  justify-content: space-between;
}
.live-pitch-panel .pitch-top h2 {
  margin: 0;
  padding: 0;
  font-size: 22px;
  line-height: 1.4;
  font-weight: 700;
  color: inherit;
}
.pitch-legend {
  gap: 18px;
}
.pitch-legend span {
  gap: 8px;
  font-weight: 600;
}
.pitch-legend i {
  width: 24px;
  height: 3px;
  background: currentColor;
  border-radius: 4px;
}
.live-pitch-panel .reference {
  color: var(--pitch-demo);
}
.live-pitch-panel .input {
  color: var(--pitch-mine);
}
.pitch-plot {
  width: 100%;
  margin-top: 12px;
}
.pitch-plot svg {
  width: 100%;
  height: 280px;
  display: block;
  overflow: visible;
  touch-action: pan-y;
}
.pitch-plot .playable {
  cursor: crosshair;
}
.pitch-plot .playable:focus-visible {
  outline: 2px solid var(--pitch-demo);
  outline-offset: 5px;
  border-radius: 6px;
}
.pitch-axis path {
  fill: none;
  stroke: var(--pitch-faint);
  stroke-width: 1;
}
.pitch-axis .vertical {
  stroke-dasharray: 3 5;
}
.pitch-axis text {
  fill: var(--pitch-muted);
  font: 500 15px var(--cet-font, sans-serif);
}
.pitch-trace,
.pitch-marker {
  stroke: currentColor;
  stroke-linejoin: round;
  stroke-linecap: round;
  fill: none;
}
.pitch-trace .baseline {
  opacity: 0.26;
  stroke-width: 1;
}
.pitch-curve {
  stroke-width: 3;
}
.pitch-bars {
  opacity: 0.86;
  stroke-width: 2.5;
}
.pitch-marker path {
  stroke-width: 1.7;
}
.pitch-marker circle {
  fill: currentColor;
  stroke: var(--pitch-paper);
  stroke-width: 2.5;
}
.pitch-selection rect {
  fill: var(--pitch-mine);
  opacity: 0.055;
}
.pitch-selection path {
  stroke: var(--pitch-mine);
  stroke-width: 1.3;
  stroke-dasharray: 4 4;
  opacity: 0.7;
}
.pitch-empty {
  display: grid;
  place-items: center;
  min-height: 156px;
  padding-inline: 8%;
  text-align: center;
  color: var(--pitch-muted);
}
.pitch-caption {
  display: flex;
  align-items: center;
  color: var(--pitch-muted);
  min-height: 1.65em;
  margin-top: 12px;
}
.pitch-readout {
  gap: 2px clamp(12px, 4cqw, 24px);
}
.pitch-readout span {
  color: var(--pitch-text);
  white-space: nowrap;
}
.pitch-metrics {
  display: grid;
  grid-template-columns: 1.25fr 1fr auto;
  margin: 18px 0 0;
  border-top: 1px solid var(--pitch-rule);
  padding-top: 17px;
}
.pitch-metrics > div + div {
  border-left: 1px solid var(--pitch-rule);
  padding-left: clamp(14px, 4cqw, 26px);
}
.pitch-metrics dt {
  color: var(--pitch-muted);
}
.pitch-metrics dd {
  margin: 4px 0 0;
  font-size: clamp(20px, 4.4cqw, 24px);
  line-height: 1.25;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.pitch-metrics dd span {
  font-size: 15px;
  color: var(--pitch-muted);
  letter-spacing: 0;
  font-weight: 500;
}
@container (min-width: 840px) {
  .pitch-metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    margin-top: 12px;
    padding-top: 12px;
  }
  .pitch-metrics > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding-right: clamp(15px, 3cqw, 34px);
  }
  .pitch-metrics > div:last-child {
    padding-right: 0;
  }
  .pitch-metrics dd {
    margin: 0;
  }
}
@container (max-width: 385px) {
  .pitch-top {
    gap: 8px;
  }
  .pitch-legend {
    gap: 10px;
  }
  .pitch-legend span {
    gap: 5px;
  }
  .pitch-legend i {
    width: 17px;
  }
  .pitch-metrics {
    grid-template-columns: 1.18fr 1fr auto;
  }
  .pitch-metrics > div + div {
    padding-left: 8px;
  }
  .pitch-metrics dd {
    font-size: clamp(18px, 6cqw, 21px);
  }
  .pitch-metrics dd span {
    display: block;
  }
  .pitch-readout {
    gap: 3px 9px;
  }
  .pitch-caption {
    min-height: 3em;
  }
}
@container (max-width: 275px) {
  .pitch-metrics {
    grid-template-columns: 1fr;
    gap: 6px;
  }
  .pitch-metrics > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
  }
  .pitch-metrics > div + div {
    border: 0;
    padding-left: 0;
  }
  .pitch-metrics dd span {
    display: inline;
  }
}
</style>
