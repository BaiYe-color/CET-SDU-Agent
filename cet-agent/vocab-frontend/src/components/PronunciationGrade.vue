<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { motionAllowed } from '@/composables/studyMotion'
import type { Measurement, PronunciationLesson } from '@/api/pronunciation'
import PraatSpace from './PraatSpace.vue'
import resonanceInk from '@/assets/voice/resonance-ink.webp'

const props = defineProps<{ result?: Measurement; lesson?: PronunciationLesson; disabled?: boolean; previous?: Measurement | null; older?: Measurement | null; playhead?: number }>()
const emit = defineEmits<{ seek: [from: number, to?: number] }>()
const score = computed(() => props.result?.score)
const scored = computed(() => score.value?.status === 'scored' && Number.isFinite(score.value.total))
type Axis = NonNullable<Measurement['score']>['components'][number]
const axes = computed<Axis[]>(() => {
  const measured = (score.value?.components || []).filter(item => Number.isFinite(item.value))
  if (!props.lesson?.axes.length && measured.length) return measured
  const template = props.lesson?.axes.length ? props.lesson.axes : [
    ['target', '本句目标'], ['contour', '音高轮廓'], ['direction', '升降走势'],
    ['range', '音域跨度'], ['ending', '收尾变化'], ['energy', '相对轻重'],
    ['dynamics', '强度起伏'], ['timing', '时长分配'], ['pace', '整体语速'], ['pause', '词间停顿']
  ].map(([code, label]) => ({ code, label }))
  return template.map(({ code, label }) =>
    measured.find(item => item.code === code) ?? { code, label, value: null, weight: 0, detail: '' })
})
const series = computed(() => axes.value.map(a => a.value))
const complete = computed(() => series.value.length > 2 && series.value.every(Number.isFinite))
const status = computed(() => {
  const r = props.result
  if (!r) return '本次未评分'
  if (r.quality.octave_jumps) return '音高跳变'
  if (!r.words.length || r.alignment?.status === 'unavailable') return '待对齐'
  if (!r.reference) return '缺少参照'
  return '本次未评分'
})
function matching(candidate?: Measurement | null) {
  const p = candidate?.score
  const s = score.value
  if (!props.result || !scored.value || p?.status !== 'scored' || !p.comparison_key || !Number.isFinite(p.total) ||
    p.comparison_key !== s?.comparison_key || p.version !== s.version ||
    candidate?.exercise_id !== props.result.exercise_id || candidate?.comparison_key !== props.result.comparison_key) return
  const prev = p.components.filter(c => Number.isFinite(c.value))
  if (prev.length !== axes.value.filter(a => a.value != null).length) return
  const matched = axes.value.map(a => a.value == null ? null :
    prev.find(c => c.code === a.code && c.weight === a.weight)?.value)
  if (matched.some(v => v === undefined)) return
  return { total: p.total!, values: matched as (number | null)[] }
}
const previous = computed(() => matching(props.previous))
const older = computed(() => previous.value ? matching(props.older) : undefined)
const selected = ref(0)
const amount = ref(motionAllowed.value ? 0 : 1)
const total = computed(() => Number(score.value?.total ?? 0))
const delta = computed(() => previous.value ? total.value - previous.value.total : 0)
const signed = (n: number) => (n > .049 ? '+' : '') + n.toFixed(1)
const uid = 'prosody-' + useId().replace(/[^a-z0-9_-]/gi, '')
const scanSeconds = 2.7
const clamped = (t: number) => Math.min(1, Math.max(0, t))
const ease = (t: number) => 1 - (1 - clamped(t)) ** 3
const dialProgress = computed(() => {
  const t = clamped((amount.value - .05) / .90)
  return t * (2 - t)
})
const elapsedAt = (i: number) => clamped((amount.value - .065 - .68 * i / axes.value.length) / .27)
const scanAngle = computed(() => 360 * clamped((amount.value - .065) / .68))
const beamOpacity = computed(() => Math.min(clamped(amount.value / .08), clamped((.89 - amount.value) / .16)))
const pulse = ref(0)
const settled = computed(() => amount.value >= 1)
const angle = (i: number) => Math.PI * 2 * i / axes.value.length - Math.PI / 2
function coord(index: number, radius: number) {
  return { x: 250 + radius * Math.cos(angle(index)), y: 203 + radius * Math.sin(angle(index)) }
}
const radius = 121
const vertex = (index: number, percent: number) => coord(index, radius * percent / 100)
function contour(values: (number | null)[]) {
  if (values.length < 3) return ''
  const length = values.length
  const xy = (point: { x: number; y: number }) => point.x.toFixed(2) + ' ' + point.y.toFixed(2)
  const bend = 4 / 3 * Math.tan(Math.PI / (2 * length))
  function handle(i: number, direction: number, value: number) {
    const point = vertex(i, value)
    const scale = direction * bend * value * radius / 100
    return xy({ x: point.x - scale * Math.sin(angle(i)), y: point.y + scale * Math.cos(angle(i)) })
  }
  let path = ''
  for (let i = 0; i < length; i++) {
    const next = (i + 1) % length
    const a = values[i], b = values[next]
    if (a == null || b == null) continue
    if (!path || values[(i + length - 1) % length] == null) path += ' M' + xy(vertex(i, a))
    path += ' C' + handle(i, 1, a) + ' ' + handle(next, -1, b) + ' ' + xy(vertex(next, b))
  }
  return values.every(Number.isFinite) ? path + ' Z' : path
}
const points = computed(() => axes.value.map((a, i) => a.value == null ? null : a.value * ease(elapsedAt(i))))
const spring = (t: number) => t >= 1 ? 1 : t <= 0 ? 0 :
  1 - Math.exp(-7.4 * t) * (Math.cos(8.3 * t) + .89 * Math.sin(8.3 * t))
const shape = computed(() => axes.value.map((axis, i) => {
  if (axis.value == null) return null
  return axis.value * (.08 * ease(amount.value / .12) + .92 * spring(elapsedAt(i)))
}))
const currentNodes = computed(() => shape.value.map((value, i) => vertex(i, value ?? 100)))
const focusPoint = computed(() => axes.value[selected.value]?.value != null ? currentNodes.value[selected.value] : undefined)
const panel = computed(() => settled.value ? selected.value :
  Math.min(axes.value.length - 1, Math.floor(scanAngle.value * axes.value.length / 360)))
const spotlight = computed(() => amount.value > .91 ? selected.value : panel.value)
const active = computed(() => axes.value[spotlight.value])
const shift = computed(() => {
  const now = active.value?.value, last = previous.value?.values[spotlight.value]
  return now != null && last != null ? signed(now - last) : ''
})
const practiceHint = computed(() => props.lesson?.axes.find(a => a.code === active.value?.code))
function metricFor(axis?: string) {
  const map = { range: 'pitch_range_st', dynamics: 'intensity_range_db', ending: 'ending_delta_st',
    pause: 'pause_ms', pace: 'utterance_ms' } as const
  const code = axis as keyof typeof map
  if (!code || !map[code]) return
  return features.value.find(f => f.key === map[code] && f.current !== '—')
}
const measuredFeature = computed(() => metricFor(active.value?.code))
function reading(index: number) {
  const axis = axes.value[index]
  if (axis.value != null) return display(points.value[index])
  const f = !scored.value ? metricFor(axis.code) : undefined
  return f ? f.current + ' ' + f.unit : '—'
}
const display = (v?: number | null) => v != null && Number.isFinite(v) ? v.toFixed(1) : '—'
const attempts = computed(() => {
  const index = spotlight.value
  const rows = [{ label: '本次', period: 'current', value: points.value[index] ?? null }]
  if (previous.value) rows.push({ label: '上次', period: 'previous', value: previous.value.values[index] })
  if (older.value) rows.push({ label: '上上次', period: 'older', value: older.value.values[index] })
  return rows
})
const radarPath = computed(() => contour(shape.value))
const outline = computed(() => contour(series.value))
const selectionLine = computed(() => {
  const p = focusPoint.value
  return p ? 'M250,203 L' + p.x + ',' + p.y : ''
})
const rings = [20, 40, 60, 80, 100].map(value => radius * value / 100)
const labels = computed(() => axes.value.map((item,i) => {
  const anchor = coord(i, 190)
  const outside = Math.cos(angle(i))
  return { ...anchor, x: anchor.x + outside * 15, edge: vertex(i, 100), text: item.label }
}))
const focus = ref<HTMLElement>()
let animation = 0
let observer: IntersectionObserver | undefined
let shown = false
let start = 0
function animate() {
  if (animation) cancelAnimationFrame(animation)
  animation = 0
  if (!motionAllowed.value || !axes.value.length || typeof requestAnimationFrame === 'undefined') {
    amount.value = 1
    return
  }
  amount.value = 0
  start = performance.now()
  const step = (now: number) => {
    amount.value = clamped((now-start)/(scanSeconds * 1000))
    if (amount.value < 1) animation = requestAnimationFrame(step)
    else animation = 0
  }
  animation = requestAnimationFrame(step)
}
function choose(index: number) {
  if (animation) cancelAnimationFrame(animation)
  animation = 0
  amount.value = 1
  selected.value = index
  pulse.value++
}
watch([score, () => props.lesson], () => {
  const primary = axes.value.findIndex(a => a.code === props.lesson?.primary)
  selected.value = primary >= 0 ? primary : axes.value.reduce((low, a, i, all) =>
    (a.value ?? 101) < (all[low].value ?? 101) ? i : low, 0)
  if (shown) animate()
}, { immediate: true })
watch(motionAllowed, () => { if (shown) animate() })
onMounted(() => {
  if (focus.value && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(entries => {
      const visible = entries.some(e => e.isIntersecting)
      focus.value?.classList.toggle('out-of-view', !visible)
      if (visible) {
        if (!shown) animate()
        shown = true
      }
    }, { threshold: .12 })
    observer.observe(focus.value)
  } else {
    shown = true
    animate()
  }
})
onBeforeUnmount(() => {
  observer?.disconnect()
  if (animation) cancelAnimationFrame(animation)
})

const metrics = [
  ['median_f0_hz', '基频中位数', 'Hz'],
  ['f0_p10_hz', '基频 P10', 'Hz'],
  ['f0_p90_hz', '基频 P90', 'Hz'],
  ['pitch_range_st', '音域跨度', '半音'],
  ['ending_delta_st', '收尾变化', '半音'],
  ['intensity_range_db', '强度跨度', 'dB'],
  ['hnr_median_db', '谐噪比中位数', 'dB'],
  ['voiced_percent', '有声帧比例', '%'],
  ['utterance_ms', '发音时长', 'ms'],
  ['word_rate_per_minute', '语速', '词/分'],
  ['pause_ms', '词间停顿合计', 'ms'],
  ['pause_percent', '停顿占比', '%']
] as const
const fmt = (n: number | undefined | null) =>
  typeof n === 'number' && Number.isFinite(n) ? String(Number(n.toFixed(2))) : '—'
const mainMetrics = ['median_f0_hz', 'intensity_range_db', 'hnr_median_db', 'utterance_ms']
const features = computed(() => {
  const current = props.result?.features
  const other = props.result?.reference?.result?.features
  return metrics.filter(([key]) =>
    mainMetrics.includes(key) ||
    (key !== 'word_rate_per_minute' || (props.result?.words.length ?? 0) > 1) &&
    (Number.isFinite(current?.[key]) || Number.isFinite(other?.[key]))
  ).map(([key, name, unit]) => ({
    key, name, unit, current: fmt(current?.[key]), reference: fmt(other?.[key])
  }))
})
const highlights = computed(() => features.value.filter(f =>
  mainMetrics.includes(f.key)))
</script>

<template>
  <div ref="focus" class="grade-instrument" :class="{ 'grade-motion': motionAllowed, 'has-score': settled }">
    <header class="grade-heading">
      <h2 class="voice-section-title" data-section="PROSODY">韵律评分</h2>
    </header>

    <div class="score-grid" :class="{ incomplete: !scored }">
      <div class="grade-total">
        <svg class="dial" viewBox="0 0 240 212" role="img" :aria-label="scored ? '韵律训练参考分 ' + total.toFixed(1) : status">
          <circle class="base-ring" cx="120" cy="115" r="93" pathLength="100" stroke-dasharray="77 23" transform="rotate(131.4 120 115)" />
          <circle v-if="scored" class="gain-ring" cx="120" cy="115" r="93" pathLength="100"
            :stroke-dasharray="(total * .77 * dialProgress) + ' 100'" transform="rotate(131.4 120 115)" />
          <g v-for="n in 101" :key="n" :transform="'rotate(' + (-138.6 + (n-1)*2.772) + ' 120 115)'">
            <path :d="n % 10 === 1 ? 'M120 27v11' : n % 5 === 1 ? 'M120 27v7' : 'M120 27v3.5'" :class="scored && (n-1) <= total*dialProgress ? 'lit' : 'dim'" />
          </g>
          <path v-if="scored" class="needle" d="M120 15V35" :transform="'rotate(' + (-138.6 + total * 2.772 * dialProgress) + ' 120 115)'" />
          <text class="cap" x="120" y="85">韵律参考分</text>
          <text class="number" x="120" y="137">{{ scored ? (total * dialProgress).toFixed(1) : '—' }}</text>
          <text class="scale" x="120" y="164">{{ scored ? '/ 100' : status }}</text>
        </svg>
        <p class="change" v-if="previous">上次 {{ previous.total.toFixed(1) }} <b>{{ signed(delta) }}</b></p>
        <div v-if="previous" class="keys">
          <span><i></i>本次</span>
          <span><i class="previous"></i>上次</span>
          <span v-if="older"><i class="older"></i>上上次</span>
        </div>
      </div>
      <svg viewBox="0 -16 500 438" class="radar" role="group" :aria-label="axes.length + ' 维韵律雷达图'">
        <defs>
          <linearGradient :id="uid + '-tail'" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stop-color="var(--desk-accent)" stop-opacity="0" />
            <stop offset="1" stop-color="var(--desk-accent)" stop-opacity=".18" />
          </linearGradient>
          <clipPath :id="uid + '-mesh'"><circle cx="250" cy="203" :r="radius" /></clipPath>
          <clipPath :id="uid + '-surface'"><path :d="outline" /></clipPath>
        </defs>
        <image :href="resonanceInk" x="80" y="33" width="340" height="340" class="resonance-ink"
          aria-hidden="true" :opacity=".35 + .65 * ease(amount / .44)" />
        <circle v-for="(ring, i) in rings" :key="i" cx="250" cy="203" :r="ring" class="mesh ring"
          :style="{ opacity: .22 + .65 * ease((amount - i * .023) / .14) }" />
        <line v-for="(axis,i) in labels" :key="i" x1="250" y1="203"
          :x2="axis.edge.x" :y2="axis.edge.y" class="mesh" />
        <path v-if="older" :d="contour(older.values)" class="older-shape" />
        <path v-if="previous" :d="contour(previous.values)" class="old-shape" />
        <path v-if="radarPath" :d="radarPath" class="shape" />
        <g v-if="!settled" class="scanner" :clip-path="'url(#' + uid + '-mesh)'" :opacity="beamOpacity">
          <g :transform="'rotate(' + scanAngle + ' 250 203)'">
            <path d="M250 203 L125 127 A146 146 0 0 1 250 57 Z" :fill="'url(#' + uid + '-tail)'" />
            <path d="M250 203 V54" class="beam" />
            <path d="M250 203 V54" class="beam-edge" />
          </g>
        </g>
        <g v-if="settled && motionAllowed" class="scanner" :clip-path="'url(#' + uid + (complete ? '-surface)' : '-mesh)')">
          <g class="orbit">
            <path d="M250 203 L125 127 A146 146 0 0 1 250 57 Z" :fill="'url(#' + uid + '-tail)'" opacity=".21" />
            <path d="M250 203 V54" class="beam-edge" opacity=".19" />
          </g>
        </g>
        <path v-if="settled && motionAllowed && outline" :d="outline" pathLength="100" class="glide" />
        <path v-if="settled && focusPoint" :key="'mark'+pulse" :d="selectionLine" class="focus-stroke" pathLength="1" />
        <circle cx="250" cy="203" r="3.2" class="pivot" />
        <g v-if="focusPoint && settled" :key="'pulse'+pulse"
          :transform="'translate(' + focusPoint.x + ' ' + focusPoint.y + ')'" class="scanner">
          <circle class="echo" r="6.4" />
          <circle class="echo second" r="6.4" />
        </g>
        <g v-for="(axis,i) in labels" :key="axes[i].code" role="button" tabindex="0"
          :aria-label="axis.text + (axes[i].value != null ? ' ' + axes[i].value + ' 分' : reading(i) === '—' ? ' 暂无分数' : ' 实测 ' + reading(i))" :aria-pressed="i === spotlight"
          :class="{ chosen: i === spotlight }" @click="choose(i)" @keydown.enter.prevent="choose(i)"
          @keydown.space.prevent="choose(i)">
          <circle v-if="axes[i].value != null && !settled && elapsedAt(i) > 0" class="arrival"
            :cx="currentNodes[i].x" :cy="currentNodes[i].y" :r="5 + elapsedAt(i)*11" :opacity="1-elapsedAt(i)" />
          <line :x1="currentNodes[i].x" :y1="currentNodes[i].y" :x2="axis.x" :y2="axis.y"
            stroke="transparent" stroke-width="26" pointer-events="stroke" />
          <circle :cx="currentNodes[i].x" :cy="currentNodes[i].y" r="12" fill="transparent" />
          <circle v-if="axes[i].value == null" class="vacant" :cx="axis.edge.x" :cy="axis.edge.y" r="4"
            :opacity=".2 + .8 * ease(elapsedAt(i))" />
          <circle v-else class="dot" :cx="currentNodes[i].x" :cy="currentNodes[i].y" :opacity="ease(elapsedAt(i) * 3)"
            :r="i === spotlight ? 5.1 : 3.6" />
          <rect :x="axis.x-43" :y="axis.y-23" width="86" height="46" />
          <text class="component-label" :x="axis.x" :y="axis.y-4">{{ axis.text }}</text>
          <text class="subscore" :class="{ actual: axes[i].value == null && !scored }" :x="axis.x" :y="axis.y+16">{{ amount > 0 && elapsedAt(i) > 0 ? reading(i) : '—' }}</text>
        </g>
      </svg>
      <section v-if="active" :key="pulse" class="axis-focus" :aria-live="settled ? 'polite' : 'off'">
        <div class="axis-name"><h3>{{ active.label }}</h3></div>
        <div class="readout">
          <template v-if="active.value == null && measuredFeature && !scored">
            <strong>{{ measuredFeature.current }}</strong><span>{{ measuredFeature.unit }}</span>
          </template>
          <template v-else><strong>{{ display(points[spotlight]) }}</strong><span>{{ active.value != null ? '分' : '待测' }}</span></template>
          <b v-if="settled && shift">{{ shift }}</b>
        </div>
        <div class="attempts" role="list" :aria-label="active.label + '近三次成绩'">
          <div v-for="row in attempts" :key="row.period" class="attempt" :class="row.period" role="listitem">
            <span>{{ row.label }}</span>
            <div class="track" aria-hidden="true">
              <i v-if="row.value != null" :style="{ transform: 'scaleX(' + clamped(row.value / 100) + ')' }"></i>
            </div>
            <b>{{ display(row.value) }}</b>
          </div>
        </div>
        <div v-if="settled && active.observed != null && active.expected != null" class="paired">
          <span>本次 <b>{{ fmt(active.observed) }}</b></span>
          <span>示范 <b>{{ fmt(active.expected) }}</b></span>
          <small>{{ active.unit === '百分点' ? '%' : active.unit }}</small>
        </div>
        <div v-else-if="settled && measuredFeature && (scored || active.value != null)" class="paired">
          <span>{{ measuredFeature.name }} <b>{{ measuredFeature.current }}</b></span><small>{{ measuredFeature.unit }}</small>
        </div>
        <div v-if="settled && practiceHint" class="axis-practice">
          <p v-if="practiceHint.note && active.code !== 'target' && (practiceHint.clips[0]?.location || !active.unit)" class="axis-observation">{{ practiceHint.note }}</p>
          <p>{{ practiceHint.cue }}</p>
          <button v-for="clip in practiceHint.clips" :key="clip.start_s" class="quiet-button" type="button"
            :disabled="disabled" @click="emit('seek', clip.start_s - .09, clip.end_s + .09)">
            回听{{ clip.location || '这一处' }}
          </button>
        </div>
      </section>
    </div>

    <div v-if="highlights.length" class="feature-strip">
      <div v-for="row in highlights" :key="row.key">
        <span>{{ row.name }}</span>
        <strong>{{ row.current }} <small v-if="row.current !== '—'">{{ row.unit }}</small></strong>
      </div>
    </div>
    <slot name="guidance" />
    <PraatSpace v-if="result" :key="result.trace?.[0]?.started_at ?? result.exercise_id" :result="result"
      :playhead="playhead" @seek="(from, to) => emit('seek', from, to)" />
    <section v-if="result" class="measures" aria-label="声学测量明细">
      <h3 class="voice-section-title" data-section="MEASUREMENTS">声学测量明细</h3>
      <table>
        <thead><tr><th>特征</th><th>单位</th><th>本次录音</th><th>参照音</th></tr></thead>
        <tbody>
          <tr v-for="row in features" :key="row.key">
            <th scope="row">{{ row.name }}</th><td>{{ row.unit }}</td>
            <td>{{ row.current }}</td><td>{{ row.reference }}</td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>

<style scoped>
.grade-instrument {
  --attempt-previous: var(--rl-gold, #c59737);
  --attempt-older: var(--rl-orange, #d26b35);
  color: var(--desk-ink); font-weight: 750; font-variant-numeric: tabular-nums; container-type: inline-size; }
.grade-heading, .readout, .paired, .keys, .keys span, .axis-name {
  display: flex;
  align-items: center;
  gap: 10px;
}
.grade-heading, .axis-name { justify-content: space-between; flex-wrap: wrap; }
.grade-heading { margin: 0; }
.grade-instrument h2, .grade-instrument h3, .grade-instrument p { margin: 0; }
.grade-instrument h2 { font-weight: 800; font-size: 22px; line-height: 1.45; }
.grade-instrument h3 { font-weight: 750; font-size: 18px; }
.grade-instrument p { font-size: 15px; line-height: 1.75; color: var(--desk-hint); }
.score-grid {
  display: grid;
  grid-template-columns: minmax(170px, .92fr) minmax(410px, 1.85fr) minmax(245px, 1.12fr);
  align-items: center;
  gap: clamp(6px, 1.3vw, 22px);
  padding: 12px 0 18px;
}
.grade-total { display: flex; flex-direction: column; align-items: center; align-self: center; }
svg { display: block; max-width: 100%; }
svg text { font-weight: 700; text-anchor: middle; fill: var(--desk-ink); font-family: var(--rl-sans, sans-serif); }
.dial { width: 100%; max-width: 265px; margin-bottom: -14px; }
.dial circle { fill: none; stroke-width: 2.4; stroke-linecap: butt; }
.dial .needle { stroke: var(--desk-em); stroke-width: 2.6; }
.base-ring, .dim, .mesh { stroke: var(--desk-line); }
.gain-ring, .lit { stroke: var(--desk-accent); }
.lit, .dim { stroke-width: 1.15; }
.dial .cap { font-size: 15px; font-weight: 700; }
.dial .number { font: 760 50px/1 var(--rl-mono, monospace); letter-spacing: -.055em; }
.dial .scale { font-size: 15px; fill: var(--desk-hint); }
.keys { margin-top: 14px; flex-wrap: wrap; justify-content: center; gap: 8px 12px; font-size: 15px; }
.keys span { gap: 6px; }
.keys i { width: 16px; height: 3px; background: var(--desk-accent); }
.keys .previous { background: none; border-top: 3px dashed var(--attempt-previous); }
.keys .older { background: none; border-top: 3px dotted var(--attempt-older); }
.change b, .readout b { color: var(--desk-accent); margin-left: 4px; }
.radar { width: 100%; max-height: 446px; overflow: visible; }
.radar g[role="button"] { cursor: pointer; outline: none; }
.radar .mesh { fill: none; stroke-width: .9; }
.radar .ring { stroke-dasharray: 1.7 3.4; }
.resonance-ink {
  clip-path: circle(49%);
  mix-blend-mode: multiply;
  transform-origin: 250px 203px;
  pointer-events: none;
}
:global(html[data-theme="dark"] .grade-instrument .resonance-ink) {
  filter: invert(1) hue-rotate(180deg);
  mix-blend-mode: screen;
}
.grade-motion .resonance-ink { animation: ink-drift 68s linear infinite; }
@keyframes ink-drift { to { transform: rotate(360deg); } }
.radar .scanner, .radar .glide, .radar .focus-stroke { pointer-events: none; }
.radar .pivot { fill: var(--desk-accent); stroke: var(--desk-raised); stroke-width: 1.3; }
.radar .beam, .radar .beam-edge { stroke: var(--desk-accent); stroke-linecap: round; }
.radar .beam { stroke-width: 6; opacity: .15; }
.radar .beam-edge { stroke-width: 1.8; }
.radar .orbit { transform-origin: 250px 203px; animation: track-sweep 6.6s linear infinite; }
.radar .glide {
  stroke: var(--desk-raised);
  stroke-width: 1.1;
  stroke-linecap: round;
  stroke-dasharray: 4 96;
  fill: none;
  animation: rim-sweep 6.6s linear infinite;
}
.radar .focus-stroke { stroke: var(--desk-em); stroke-width: 2.15; opacity: .87; }
.grade-motion .focus-stroke { stroke-dasharray: 1; animation: focus-draw .42s cubic-bezier(.18,.78,.22,1) both; }
.radar .arrival, .radar .echo { fill: none; stroke: var(--desk-accent); stroke-width: 2; }
.radar .echo { stroke: var(--desk-em); transform-origin: 0 0; opacity: 0; }
.grade-motion .echo { animation: resonate 2.9s ease-out infinite; }
.grade-motion .echo.second { animation-delay: .28s; }
.grade-motion.has-score .axis-focus .readout { animation: score-in .45s cubic-bezier(.16,.8,.24,1.24) both; }
.grade-motion.has-score .attempt .track i {
  animation: gauge-in .52s cubic-bezier(.16,.8,.24,1) var(--delay, 0ms) both;
}
.grade-instrument.out-of-view :is(.echo,.orbit,.glide,.resonance-ink) { animation-play-state: paused; }
@keyframes track-sweep { to { transform: rotate(360deg); } }
@keyframes rim-sweep { from { stroke-dashoffset: 6; } to { stroke-dashoffset: -94; } }
@keyframes resonate {
  0% { opacity: .8; transform: scale(.68); }
  65%,100% { opacity: 0; transform: scale(2.8); }
}
@keyframes focus-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes gauge-in { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0); } }
@keyframes score-in { from { opacity: .1; transform: translateY(9px); } to { opacity: 1; transform: translateY(0); } }
.radar .old-shape { fill: none; stroke: var(--attempt-previous); stroke-width: 2.95; stroke-dasharray: 7 5; }
.radar .older-shape { fill: none; stroke: var(--attempt-older); stroke-width: 3; stroke-dasharray: 2.4 5.6; }
.radar .shape {
  stroke: var(--desk-accent);
  stroke-width: 3.45;
  stroke-linejoin: round;
  fill: none;
}
.radar .dot { fill: var(--desk-accent); stroke: var(--desk-paper,var(--desk-raised)); stroke-width: 1.4; }
.radar .chosen .dot { stroke: var(--desk-raised); fill: var(--desk-em); }
.radar rect { fill: transparent; stroke: transparent; }
.radar g[role="button"] :is(.component-label,.subscore) { transition: fill .18s; }
.radar :is(.chosen,g[role="button"]:hover,g[role="button"]:focus-visible) text { fill: var(--desk-em); }
.radar g[role="button"]:focus-visible rect { stroke: var(--desk-em); stroke-dasharray: 3 3; }
.radar .component-label { font-size: 16px; font-weight: 700; }
.radar .subscore { fill: var(--desk-accent); font: 700 17px var(--rl-mono, monospace); }
.axis-focus {
  min-height: 222px;
  padding-left: clamp(15px, 2vw, 28px);
}
.paired small { color: var(--desk-hint); font-size: 15px; }
.readout { align-items: baseline; gap: 6px; }
.readout strong { font: 700 45px/1.4 var(--rl-mono, monospace); letter-spacing: -.045em; }
.attempts { display: grid; gap: 11px; margin: 9px 0 17px; }
.attempt {
  --bar: var(--desk-accent);
  display: grid;
  grid-template-columns: 3em minmax(0, 1fr) 5.2ch;
  align-items: center;
  gap: 12px;
  font-size: 16px;
  line-height: 1.25;
  font-weight: 750;
}
.attempt.previous { --bar: var(--attempt-previous); --delay: 85ms; }
.attempt.older { --bar: var(--attempt-older); --delay: 170ms; }
.attempt b { font: 800 17px/1.2 var(--rl-mono, monospace); text-align: right; }
.attempt.current b { color: var(--desk-accent); }
.track { height: 12px; background: var(--desk-line); overflow: hidden; }
.track i { display: block; height: 100%; transform-origin: left; background: var(--bar); }
.paired { flex-wrap: wrap; font-size: 15px; margin-bottom: 9px; }
.vacant { fill: var(--desk-paper); stroke: var(--desk-hint); stroke-width: 1.6; }
.chosen .vacant { stroke: var(--desk-em); stroke-width: 2.8; }
.incomplete .scale { fill: var(--desk-em); }
.grade-instrument .axis-practice p { font-size: 16px; font-weight: 590; text-wrap: pretty; line-height: 1.66; color: var(--desk-ink); }
.grade-instrument .axis-practice .axis-observation { color: var(--desk-hint); margin-bottom: 6px; }
.radar .subscore.actual { font-size: 14px; }
.axis-practice button {
  display: inline-flex;
  align-items: center;
  margin-top: 12px;
  padding: 7px 12px;
  background: var(--desk-paper);
  border: 1px solid var(--desk-line);
  color: var(--desk-accent);
  font: 680 15px/1.4 var(--rl-sans, sans-serif);
  border-radius: var(--desk-radius);
  cursor: pointer;
}
.axis-practice button:not(:disabled):hover { border-color: currentColor; background: var(--desk-soft); }
.axis-practice button:disabled { opacity: .55; cursor: default; }
.feature-strip {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  column-gap: clamp(24px, 5cqw, 78px);
  row-gap: 18px;
  margin: 22px 0 38px;
  padding: 0 clamp(0px, 2cqw, 26px);
}
.feature-strip div { display: grid; gap: 5px; min-width: 132px; }
.feature-strip span { font-weight: 760; font-size: 16px; color: var(--desk-ink); }
.feature-strip strong { font: 800 29px/1.18 var(--rl-mono, monospace); }
.feature-strip small { margin-left: .1em; color: var(--desk-hint); font-size: 15px; font-weight: 700; }
.measures { margin-top: 30px; }
.measures table { margin-top: 14px; width: 100%; text-align: right; border-collapse: collapse; font-size: 15px; }
.measures th, .measures td { padding: 9px; border-bottom: 1px solid var(--desk-line); }
.measures th:first-child { text-align: left; }
@container (max-width: 910px) {
  .score-grid { grid-template-columns: minmax(160px, .8fr) minmax(320px, 1.4fr); }
  .axis-focus { grid-column: 1/-1; padding: 15px 0 0; }
}
@container (min-width: 561px) and (max-width: 710px) {
  .feature-strip { display: grid; grid-template-columns: repeat(2,1fr); padding: 0; }
}
@container (max-width: 560px) {
  .score-grid { grid-template-columns: minmax(0,1fr); }
  .dial { max-width: 210px; }
  .feature-strip { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 22px; padding: 0; }
  .feature-strip div { min-width: 0; }
}
</style>

<style>
.grade-instrument .voice-section-title,
.pronunciation-page .voice-section-title,
#app .pronunciation-page .voice-section-title {
  display: block;
  color: var(--rl-ink, var(--desk-ink));
  font: 800 clamp(21px, 1.75vw, 26px)/1.25 var(--rl-sans, sans-serif);
  letter-spacing: -.025em;
  margin: 0;
}
.grade-instrument .voice-section-title::before,
.pronunciation-page .voice-section-title::before {
  display: block;
  content: attr(data-section);
  margin-bottom: 6px;
  color: var(--rl-link, var(--desk-em));
  font: 700 13px/1.3 var(--rl-mono,monospace);
  letter-spacing: .13em;
}
</style>
