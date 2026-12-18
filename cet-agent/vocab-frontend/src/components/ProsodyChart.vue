<script lang="ts">
import type { Measurement } from '@/api/pronunciation'

export function pitchSummary(values: Measurement['chart']['f0_hz']) {
  const voiced = values.filter((v): v is number => v != null && v > 0 && Number.isFinite(v))
  if (voiced.length < 8) return { minimum: null, ending: null, index: -1 }
  const minimum = Math.min(...voiced)
  const ending = voiced.slice(-3).sort((a, b) => a - b)[1]
  return { minimum, ending, index: values.indexOf(minimum) }
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

type Source = 'current' | 'reference' | 'previous'
type Span = { start_s: number; end_s: number }
const props = defineProps<{
  result: Measurement
  comparison?: Measurement
  media?: HTMLAudioElement | null
  source?: Source
  busy?: boolean
}>()
const emit = defineEmits<{
  seek: [from: number, to: number]
  play: [source: Source]
}>()
const box = ref<HTMLElement>()
const width = ref(620)
const time = ref<number>()
const pointer = ref<number>()
const focused = ref<number>()
const left = 48
const right = computed(() => width.value - 24)
const span = (s: Span) => s.end_s - s.start_s
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const fraction = (t: number, s: Span) => clamp((t - s.start_s) / span(s))
const x = (p: number) => left + (right.value - left) * p
const selection = computed(() => props.result.selection)
const target = computed(() => props.result.reference?.result)
const audioRows = computed(() => {
  const rows: { key: Source; label: string; data: Measurement }[] = [
    { key: 'current', label: '本次', data: props.result }
  ]
  if (target.value)
    rows.push({
      key: 'reference',
      label: props.result.reference?.label.includes('本人') ? '个人参照' : '合成示范',
      data: target.value
    })
  if (props.comparison) rows.push({ key: 'previous', label: '上次', data: props.comparison })
  return rows
})
function audioLabel(key: Source, label: string) {
  if (props.source === key) return '停止播放'
  if (key === 'reference') return label === '合成示范' ? '听标准示范' : '听个人参照'
  return '回听' + label
}
const usable = (v: number | null | undefined): v is number => v != null && Number.isFinite(v)
const range = computed(() => {
  const values = audioRows.value.flatMap((row) => row.data.chart.f0_hz.filter(usable))
  if (!values.length) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const step =
    [5, 10, 20, 25, 50, 100, 125, 150, 200, 250, 300].find(
      (s) => Math.floor((min - 1) / s) * s + 4 * s >= max + 1
    ) || 300
  const lower = Math.max(0, Math.round(((min + max) / 2 - 2 * step) / step) * step)
  return { lower: Math.min(lower, Math.floor(min / step) * step), step }
})
const hzTicks = computed(() => {
  const r = range.value
  return r ? Array.from({ length: 5 }, (_, i) => r.lower + i * r.step) : []
})
const dbFloor = computed(() => {
  const values = audioRows.value.flatMap((row) => row.data.chart.energy_dbfs.filter(usable))
  return Math.min(-60, Math.floor(Math.min(...values) / 20) * 20)
})
const dbTicks = computed(() => [0, dbFloor.value / 2, dbFloor.value])
const yHz = (v: number) =>
  range.value ? 162 - (34 * (v - range.value.lower)) / range.value.step : 162
const yDb = (v: number) => 261 - 62 * clamp((v - dbFloor.value) / -dbFloor.value)
const timeTicks = computed(() =>
  (width.value < 430 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((p) => ({
    x: x(p),
    label: (selection.value.start_s + span(selection.value) * p).toFixed(2)
  }))
)
function curve(data: Measurement, energy = false) {
  const values = energy ? data.chart.energy_dbfs : data.chart.f0_hz
  let d = ''
  let connected = false
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    const t = data.chart.time_s[i]
    if (!usable(v) || !usable(t) || t < data.selection.start_s || t > data.selection.end_s) {
      connected = false
      continue
    }
    const px = x(fraction(t, data.selection)).toFixed(2)
    const py = (energy ? yDb(v) : yHz(v)).toFixed(2)
    d += (connected ? 'L' : 'M') + px + ',' + py
    if (!connected && !usable(values[i + 1])) d += 'h0.01'
    connected = true
  }
  return d
}
const curves = computed(() =>
  audioRows.value.map((row) => ({ key: row.key, path: curve(row.data) }))
)
const lowest = computed(() => {
  const { minimum, index } = pitchSummary(props.result.chart.f0_hz)
  const t = props.result.chart.time_s[index]
  return minimum == null || !usable(t)
    ? null
    : {
        x: x(fraction(t, selection.value)),
        y: yHz(minimum),
        label: t.toFixed(2) + ' 秒，最低音高 ' + Math.round(minimum) + ' Hz'
      }
})
const energy = computed(() => {
  const row = pointer.value == null && active.value ? active.value : audioRows.value[0]
  const d = curve(row.data, true)
  return {
    key: row.key,
    label: row.label,
    line: d,
    area: d ? d + 'L' + right.value + ',261H' + left + 'Z' : ''
  }
})
const hasSyllables = computed(() => !!props.result.syllables.length)
const clips = computed(() =>
  (hasSyllables.value ? props.result.syllables : props.result.words)
    .filter((item) => usable(item.start_s) && usable(item.end_s) && span(item) > 0)
    .map((item) => ({
      label: 'text' in item ? (item.text === 'i' ? 'I' : item.text) : item.label,
      start_s: Math.max(selection.value.start_s, item.start_s),
      end_s: Math.min(selection.value.end_s, item.end_s)
    }))
    .filter((item) => span(item) > 0)
)
const active = computed(() => audioRows.value.find((row) => row.key === props.source))
const playPosition = computed(() => {
  const s = active.value?.data.selection
  if (!s || time.value == null || time.value < s.start_s || time.value > s.end_s) return
  return fraction(time.value, s)
})
const position = computed(() => pointer.value ?? playPosition.value)
const hoverTime = computed(() =>
  position.value == null
    ? undefined
    : selection.value.start_s + span(selection.value) * position.value
)
const hovered = computed(() => {
  if (
    time.value != null &&
    pointer.value == null &&
    active.value &&
    active.value.key !== 'current'
  ) {
    const data = active.value.data
    const items = hasSyllables.value ? data.syllables : data.words
    const t = time.value
    return items.length === clips.value.length
      ? items.findIndex((c) => t >= c.start_s && t < c.end_s)
      : -1
  }
  const t = hoverTime.value
  return t == null ? -1 : clips.value.findIndex((c) => t >= c.start_s && t < c.end_s)
})
const highlighted = computed(() => {
  const segment = clips.value[focused.value ?? hovered.value]
  if (focused.value == null && pointer.value == null && props.source !== 'current') return
  if (!segment) return
  const start = x(fraction(segment.start_s, selection.value))
  return { start, size: x(fraction(segment.end_s, selection.value)) - start }
})
const reading = computed(() => {
  const row = pointer.value == null && active.value ? active.value : audioRows.value[0]
  if (position.value == null || !row) return
  const { chart, selection: s } = row.data
  const t = s.start_s + span(s) * position.value
  const times = chart.time_s
  let low = 0
  let high = times.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (times[mid] < t) low = mid + 1
    else high = mid
  }
  const i = low > 0 && (low >= times.length || t - times[low - 1] < times[low] - t) ? low - 1 : low
  const hz = chart.f0_hz[i]
  const db = chart.energy_dbfs[i]
  const close = Math.abs(times[i] - t) <= 0.006
  return {
    label: row.label,
    key: row.key,
    x: x(position.value),
    time: t.toFixed(2),
    hz: close && usable(hz) ? hz : null,
    db: close && usable(db) ? db : null
  }
})
function atPoint(event: MouseEvent) {
  const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  if (!bounds.width) return 0
  return clamp(
    (((event.clientX - bounds.left) * width.value) / bounds.width - left) / (right.value - left)
  )
}
function inspect(event: PointerEvent) {
  if (event.pointerType === 'mouse' && !active.value) pointer.value = atPoint(event)
}
function clearPointer() {
  pointer.value = undefined
}
function listen(idx: number) {
  const c = clips.value[idx]
  if (c && !props.busy) emit('seek', c.start_s, c.end_s)
}
function listenFrom(p: number) {
  if (props.busy) return
  const s = selection.value
  clearPointer()
  const from = Math.max(s.start_s, Math.min(s.end_s - 0.08, s.start_s + span(s) * p))
  emit('seek', from, s.end_s)
}
function keyboard(event: KeyboardEvent) {
  if (props.busy) return
  const here = position.value ?? 0
  const step = 0.1 / span(selection.value)
  if (event.key === 'Enter' || event.key === ' ') listenFrom(here)
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') pointer.value = clamp(here + step)
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
    pointer.value = clamp(here - step)
  else if (event.key === 'Home') pointer.value = 0
  else if (event.key === 'End') pointer.value = 1
  else return
  event.preventDefault()
}
let resize: ResizeObserver | undefined
onMounted(() => {
  if (!box.value || typeof ResizeObserver === 'undefined') return
  resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 0) width.value = Math.round(entry.contentRect.width)
  })
  resize.observe(box.value)
})
onBeforeUnmount(() => resize?.disconnect())
watch(
  () => [props.media, props.source] as const,
  ([player, source], _, cleanup) => {
    time.value = undefined
    if (!player || !source) return
    clearPointer()
    let frame = 0
    const sample = () => {
      cancelAnimationFrame(frame)
      time.value = player.ended ? undefined : player.currentTime
      if (!player.ended && !player.paused && !document.hidden) frame = requestAnimationFrame(sample)
    }
    const events = ['playing', 'pause', 'timeupdate', 'seeked', 'ended']
    events.forEach((e) => player.addEventListener(e, sample))
    document.addEventListener('visibilitychange', sample)
    sample()
    cleanup(() => {
      cancelAnimationFrame(frame)
      events.forEach((e) => player.removeEventListener(e, sample))
      document.removeEventListener('visibilitychange', sample)
    })
  },
  { immediate: true }
)
</script>

<template>
  <section ref="box" class="prosody" aria-label="录音曲线与分段回听">
    <header class="plot-top">
      <h2 class="voice-section-title" data-section="COMPARISON">{{ comparison ? '前后对比' : '录音对照' }}</h2>
      <div class="listen-sources">
        <button
          v-for="row in audioRows"
          :key="row.key"
          type="button"
          :disabled="busy"
          :class="[row.key, { sounding: source === row.key && playPosition != null }]"
          @click="emit('play', row.key)"
        >
          <svg v-if="source === row.key" viewBox="0 0 26 16" aria-hidden="true">
            <rect x="6" y="1" width="14" height="14" rx="2" fill="currentColor" />
          </svg>
          <svg v-else viewBox="0 0 26 16" aria-hidden="true">
            <path d="M0 11C6 11 5 4 11 4S16 13 20 12Q23 12 26 6" />
          </svg>
          <span>{{ audioLabel(row.key, row.label) }}</span>
        </button>
      </div>
    </header>
    <div class="instrument">
      <svg
        :viewBox="'0 0 ' + width + ' 297'"
        role="slider"
        :tabindex="busy ? -1 : 0"
        :aria-disabled="busy"
        :aria-valuemin="selection.start_s"
        :aria-valuemax="selection.end_s"
        :aria-valuenow="hoverTime ?? selection.start_s"
        :aria-valuetext="(hoverTime ?? selection.start_s).toFixed(2) + ' 秒'"
        :aria-label="
          '上方是实际基频曲线，下方是' +
          energy.label +
          '录音的音量曲线。横轴为本次录音时间，单位秒。用方向键选择位置，按回车回听。'
        "
        @pointermove="inspect"
        @pointerleave="clearPointer"
        @click="listenFrom(atPoint($event))"
        @focus="pointer = playPosition ?? pointer ?? 0"
        @blur="clearPointer"
        @keydown="keyboard"
        @pointercancel="clearPointer"
      >
        <g class="guides">
          <path
            v-for="tick in timeTicks"
            :key="tick.x"
            :d="'M' + tick.x + ' 26V162M' + tick.x + ' 199V261'"
          />
          <line
            v-for="hz in hzTicks"
            :key="'hz' + hz"
            :x1="left"
            :x2="right"
            :y1="yHz(hz)"
            :y2="yHz(hz)"
          />
          <line
            v-for="db in dbTicks"
            :key="'db' + db"
            :x1="left"
            :x2="right"
            :y1="yDb(db)"
            :y2="yDb(db)"
          />
        </g>
        <g class="scale">
          <text x="0" y="14">Hz</text>
          <text
            v-for="hz in hzTicks"
            :key="'hz' + hz"
            :x="left - 9"
            :y="yHz(hz) + 5"
            text-anchor="end"
          >
            {{ hz }}
          </text>
          <text x="0" y="189">dBFS</text>
          <text :x="right" y="189" text-anchor="end">{{ energy.label }}音量</text>
          <text
            v-for="db in dbTicks"
            :key="'db' + db"
            :x="left - 9"
            :y="yDb(db) + 5"
            text-anchor="end"
          >
            {{ db }}
          </text>
          <text x="0" y="286">秒</text>
          <text v-for="tick in timeTicks" :key="tick.x" :x="tick.x" y="286" text-anchor="middle">
            {{ tick.label }}
          </text>
        </g>
        <rect
          v-if="highlighted"
          :x="highlighted.start"
          :width="highlighted.size"
          y="26"
          height="235"
          class="clip-area"
        />
        <path
          v-for="line in curves"
          :key="line.key"
          :d="line.path"
          :class="['contour', line.key]"
        />
        <circle v-if="lowest" :cx="lowest.x" :cy="lowest.y" r="4.5" class="lowest">
          <title>{{ lowest.label }}</title>
        </circle>
        <path :d="energy.area" :class="['energy-shade', energy.key]" />
        <path :d="energy.line" :class="['contour', 'volume', energy.key]" />
        <g v-if="reading" :class="['cursor', reading.key]">
          <line :x1="reading.x" :x2="reading.x" y1="22" y2="263" />
          <circle v-if="reading.hz != null" :cx="reading.x" :cy="yHz(reading.hz)" r="5" />
          <circle v-if="reading.db != null" :cx="reading.x" :cy="yDb(reading.db)" r="4" />
        </g>
      </svg>
    </div>
    <div class="plot-caption" aria-live="off">
      <div v-if="reading" class="point-readout" :class="reading.key">
        <b>{{ reading.label }}</b>
        <span>{{ reading.time }} 秒</span>
        <span>{{ reading.hz == null ? '—' : reading.hz.toFixed(0) }} Hz</span>
        <span>{{ reading.db == null ? '—' : reading.db.toFixed(1) }} dBFS</span>
      </div>
      <p v-else class="plot-note">
        {{ audioRows.length > 1 ? '曲线按时长对齐，点按可回听。' : '点按曲线回听。' }}
      </p>
    </div>
    <div
      v-if="clips.length"
      class="word-belt"
      :aria-label="hasSyllables ? '音节元音回听' : '单词回听'"
    >
      <span>{{ hasSyllables ? '听元音' : '点词回听' }}</span>
      <button
        v-for="(clip, i) in clips"
        :key="i"
        class="speech-unit"
        type="button"
        :class="{ 'is-sounding': hovered === i || focused === i }"
        :disabled="busy"
        :aria-label="
          '回听 ' +
          clip.label +
          '，' +
          clip.start_s.toFixed(2) +
          ' 至 ' +
          clip.end_s.toFixed(2) +
          ' 秒'
        "
        @mouseenter="focused = i"
        @mouseleave="focused = undefined"
        @focus="focused = i"
        @blur="focused = undefined"
        @click="listen(i)"
      >
        {{ clip.label }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.prosody {
  --ink-mine: var(--desk-em, #b4521e);
  --ink-demo: var(--desk-accent, #185d55);
  min-width: 0;
}
.plot-top,
.listen-sources,
.word-belt,
.point-readout {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.plot-top {
  justify-content: space-between;
  gap: 12px;
}
.plot-top h2 {
  margin: 0;
  line-height: 1.4;
  font-size: 22px;
  color: var(--rl-ink);
}
.prosody button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 14px;
  min-height: 42px;
  line-height: 1.3;
  font: 580 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
  border: 1px solid var(--rl-line);
  border-radius: var(--rl-control);
  background: var(--rl-raised);
  color: var(--rl-ink);
  cursor: pointer;
}
.prosody button:not(:disabled):hover,
.prosody button.is-sounding,
.prosody button.sounding {
  background: var(--rl-hover);
  color: var(--rl-ok);
  border-color: var(--rl-teal);
}
.prosody button:disabled {
  opacity: 0.6;
}
.current {
  --trace: var(--ink-mine);
}
.reference {
  --trace: var(--ink-demo);
  --pattern: 6 5;
}
.previous {
  --trace: var(--rl-muted);
  --pattern: 1 5;
}
.listen-sources svg {
  width: 26px;
  height: 16px;
  overflow: visible;
}
.prosody .listen-sources button {
  min-width: 130px;
  color: var(--trace);
  font-weight: 600;
}
.prosody .listen-sources button.sounding {
  border-color: var(--trace);
  background: color-mix(in srgb, var(--trace) 8%, var(--rl-raised));
}
.listen-sources path:first-child {
  fill: none;
  stroke: var(--trace);
  stroke-width: 2.8;
  stroke-linecap: round;
  stroke-dasharray: var(--pattern, none);
}
.instrument {
  position: relative;
  margin: 20px 0 4px;
  font-variant-numeric: tabular-nums;
}
.instrument > svg {
  width: 100%;
  height: 297px;
  display: block;
  overflow: visible;
  cursor: crosshair;
  touch-action: pan-y;
}
.guides {
  fill: none;
  stroke: var(--rl-line);
  stroke-width: 1;
  stroke-dasharray: 3 4;
}
.scale {
  font: 500 15px var(--cet-font, sans-serif);
  fill: var(--rl-muted);
}
.contour {
  fill: none;
  stroke: var(--trace);
  stroke-width: 2.4;
  stroke-dasharray: var(--pattern, none);
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.84;
}
.contour.current {
  stroke-width: 3.4;
  opacity: 1;
}
.contour.volume {
  stroke-width: 1.8;
  stroke-dasharray: none;
}
.energy-shade {
  fill: var(--trace);
  opacity: 0.14;
}
.lowest {
  fill: var(--ink-mine);
  stroke: var(--rl-raised);
  stroke-width: 1.5;
}
.clip-area {
  fill: var(--rl-teal);
  opacity: 0.12;
}
.cursor line {
  stroke: var(--trace);
  stroke-width: 1.5;
}
.cursor circle {
  fill: var(--trace);
  stroke: var(--rl-raised);
  stroke-width: 2;
}
.plot-caption {
  display: flex;
  align-items: center;
  min-height: 1.7em;
  margin-top: 10px;
  font-size: 16px;
}
.point-readout {
  gap: 3px clamp(9px, 3cqw, 22px);
}
.point-readout span {
  white-space: nowrap;
}
.point-readout b {
  color: var(--trace);
}
.plot-note,
.word-belt span {
  font-size: 16px;
  color: var(--rl-muted);
  line-height: 1.65;
}
.plot-note {
  margin: 0;
}
.word-belt {
  margin-top: 14px;
}
.word-belt span {
  margin-right: 4px;
}
.prosody button.speech-unit {
  font-weight: 550;
  padding-inline: 14px;
}
@container (max-width: 555px) {
  .listen-sources {
    gap: 6px;
  }
  .listen-sources button {
    padding-inline: 8px;
    white-space: nowrap;
  }
  .plot-top h2 {
    font-size: 22px;
  }
  .plot-caption {
    min-height: 3.3em;
  }
  .prosody .listen-sources button {
    min-width: 0;
    flex: 1 1 112px;
    padding-inline: 5px;
  }
  .listen-sources {
    width: 100%;
  }
  .point-readout {
    gap: 2px 8px;
  }
}
@container (max-width: 375px) {
  .listen-sources {
    width: 100%;
  }
  .prosody .listen-sources button {
    flex: 1;
    padding-inline: 5px;
    gap: 4px;
  }
  .listen-sources svg {
    width: 20px;
  }
  .scale {
    font-size: 15px;
  }
  .point-readout {
    font-size: 16px;
  }
}
@container (max-width: 350px) {
  .prosody .listen-sources button {
    flex-direction: column;
    padding: 6px 1px;
  }
}
</style>
