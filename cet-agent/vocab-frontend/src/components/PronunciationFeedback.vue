<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Exercise, Measurement, Practice } from '@/api/pronunciation'
import PronunciationCoach from './PronunciationCoach.vue'
import PronunciationDashboard from './PronunciationDashboard.vue'
import PronunciationGrade from './PronunciationGrade.vue'
import ProsodyChart, { pitchSummary } from './ProsodyChart.vue'

type Step = Measurement['trace'][number]
const props = defineProps<{
  practice: Practice
  previous: Practice | null
  older?: Practice | null
  exercise: Exercise
  fresh: boolean
  busy: boolean
  retryDisabled?: boolean
  comparing?: boolean
  comparisonError?: string
  playbackError?: string
  playhead: number
  media?: HTMLAudioElement | null
}>()
const emit = defineEmits<{
  seek: [from: number, to?: number]
  retry: []
  retryComparison: []
  playCurrent: []
  playReference: []
  playPrevious: []
  coachBusy: [busy: boolean]
  feedback: []
  progress: [
    state: {
      trace: Step[]
      busy: boolean
      status: 'idle' | 'running' | 'completed' | 'interrupted' | 'failed'
      error?: string
    }
  ]
}>()
type Source = 'current' | 'reference' | 'previous'
const source = ref<Source>()
const comparisonPanel = ref<HTMLElement>()
const advicePanel = ref<HTMLElement>()
defineExpose({ comparisonPanel, advicePanel })
watch(
  () => props.media,
  (media, _, cleanup) => {
    source.value = undefined
    if (!media) return
    const update = () => {
      const id = media.paused || media.ended ? undefined : media.dataset.replay
      source.value =
        id === 'learner' || id === 'input'
          ? 'current'
          : id === 'reference'
            ? 'reference'
            : id === 'comparison'
              ? 'previous'
              : undefined
    }
    const clear = () => {
      source.value = undefined
    }
    const events = ['play', 'playing', 'loadedmetadata', 'pause', 'ended', 'error']
    events.forEach((event) => media.addEventListener(event, update))
    media.addEventListener('emptied', clear)
    update()
    cleanup(() => {
      events.forEach((event) => media.removeEventListener(event, update))
      media.removeEventListener('emptied', clear)
    })
  },
  { immediate: true }
)
function listen(key: Source) {
  if (props.busy) return
  if (key === 'current') emit('playCurrent')
  else if (key === 'reference') emit('playReference')
  else if (key === 'previous' && prior.value) emit('playPrevious')
}
const result = computed(() => props.practice.result)
const lesson = computed(() => props.practice.lesson)
const promptPieces = computed(() => {
  const model = lesson.value?.model || props.exercise.display
  const anchor = lesson.value?.anchor
  if (!anchor) return [model]
  const start = model.lastIndexOf(anchor)
  return start < 0 ? [model] : [model.slice(0, start), anchor, model.slice(start + anchor.length)]
})
const prior = computed(() => {
  const { previous, practice } = props
  if (
    !previous?.result ||
    !practice.result?.comparison_key ||
    previous.status !== 'completed' ||
    previous.is_reference ||
    practice.is_reference ||
    previous.id === practice.id ||
    previous.created_at >= practice.created_at ||
    previous.exercise_id !== practice.exercise_id ||
    previous.result.exercise_id !== practice.result.exercise_id ||
    previous.result.comparison_key !== practice.result.comparison_key
  )
    return
  return previous.result
})
function seek(from: number, to?: number) {
  if (!props.busy) emit('seek', from, to)
}
const first = computed(() => result.value?.findings[0])
const metric = computed(() =>
  result.value?.metrics.find((item) => item.code === first.value?.issue_code)
)
const focus = computed(() => {
  const r = result.value
  const item = first.value
  if (!r || !item || !r.words.length || r.alignment?.status === 'unavailable') return
  const { start_s, end_s } = item
  let from = start_s
  let to = end_s
  if (item.issue_code === 'phrase_boundary') {
    const before = r.words
      .slice()
      .reverse()
      .find((w) => w.end_s <= start_s + 0.002)
    const after = r.words.find((w) => w.start_s >= end_s - 0.002)
    from = before?.start_s ?? start_s - 0.3
    to = after?.end_s ?? end_s + 0.3
  }
  from = Math.max(from, r.selection.start_s)
  to = Math.min(to, r.selection.end_s)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return
  const words = r.words.filter((w) => w.end_s > from && w.start_s < to)
  const text = words
    .map((w) => (w.text === 'i' ? 'I' : w.text))
    .join(item.issue_code === 'phrase_boundary' ? ' / ' : ' ')
  return { from, to, text }
})
const headline = computed(() => {
  if (!result.value?.words.length || result.value.alignment?.status === 'unavailable')
    return '先确认录音范围'
  if (result.value.quality.octave_jumps) return '先检查音高范围'
  if (first.value?.state === 'uncertain') return '先回听这段录音'
  const state = first.value?.state
  const matched = state === 'matched'
  switch (first.value?.issue_code) {
    case 'sentence_stress':
      return matched ? '重点词已经突出' : '把重点词再读清楚一点'
    case 'intonation':
      return matched ? '句尾的升降符合语境' : '再听听句尾的升降'
    case 'word_stress':
      return matched
        ? '重音落在了目标音节'
        : state === 'close'
          ? '音节之间的轻重差别不明显'
          : '试着换一个重读音节'
    case 'phrase_boundary':
      return matched
        ? '两段之间的停顿合适'
        : state === 'close'
          ? '两段之间可以稍停一拍'
          : '把中间的停顿缩短一点'
    default:
      return '这一遍的发音'
  }
})
const observation = computed(() => {
  const r = result.value
  if (!r) return ''
  if (r.alignment && r.alignment.status !== 'aligned') return r.alignment.message
  if (r.quality.octave_jumps) return '录音里出现了音高突然跳动的片段，影响了这次测量。'
  const m = metric.value
  if (
    m?.code === 'sentence_stress' &&
    m.value != null &&
    focus.value?.text &&
    m.state !== 'uncertain'
  ) {
    const relation =
      m.value === 0
        ? '接近句中各词的音量中位数'
        : '比句中各词的音量中位数' +
          (m.value > 0 ? '高 ' : '低 ') +
          Math.abs(m.value).toFixed(1) +
          ' dB'
    return focus.value.text + ' 的音量' + relation + '。'
  }
  if (m?.code === 'phrase_boundary' && m.value != null && focus.value?.text) {
    return (
      '在 ' +
      focus.value.text +
      ' 之间测到 ' +
      m.value.toFixed(2) +
      ' 秒间隔。回听时，留意前一个词的收尾。'
    )
  }
  return (first.value?.evidence || m?.detail || '').replaceAll('；', '。')
})
const instruction = computed(() => {
  const r = result.value
  if (!r) return ''
  if (r.quality.octave_jumps) return '在分析设置里调整音高范围，用平常说话的音量完整读一遍。'
  if (!r.words.length || r.alignment?.status === 'unavailable')
    return '从第一个词开始完整读一遍。回听时，确认选区里包含整段发音。'
  if (first.value?.state === 'uncertain')
    return '放慢一点，保留开头和结尾的声音。听完示范，再连贯地读一遍。'
  const tip = first.value?.suggestion || props.exercise.tip
  if (!focus.value?.text) return tip
  if (first.value?.state === 'matched' && first.value.issue_code === 'sentence_stress')
    return (
      '保持 ' + focus.value.text + ' 的重音，稍微加快语速再读一遍。听听这一遍还能不能听清重点。'
    )
  if (first.value?.state !== 'adjust') return tip
  if (first.value.issue_code === 'sentence_stress')
    return '把整句连起来读，稍微突出 ' + focus.value.text + '，前后的词轻轻带过。'
  if (first.value.issue_code === 'phrase_boundary')
    return '把整句连起来读，只在两个意群之间稍停一拍。'
  return tip
})
const valid = (data: Measurement) =>
  data.words.length &&
  !data.quality.octave_jumps &&
  data.alignment?.status !== 'unavailable' &&
  data.metrics.every((m) => m.state !== 'uncertain')
const difference = computed(() => {
  const now = result.value
  const before = prior.value
  const current = metric.value
  if (!now || !before || !current || !valid(now) || !valid(before)) return ''
  const old = before.metrics.find((m) => m.code === current.code && m.unit === current.unit)
  if (
    current.value == null ||
    old?.value == null ||
    !Number.isFinite(old.value) ||
    !Number.isFinite(current.value)
  )
    return ''
  if (current.code === 'word_stress')
    return current.value === old.value
      ? '两次都更突出第 ' + current.value + ' 音节。'
      : '上次更突出第 ' + old.value + ' 音节。'
  if (current.code === 'sentence_stress') {
    if (old.value === 0) return '上次目标词的音量接近中位数。'
    return (
      '上次比中位数' + (old.value > 0 ? '高 ' : '低 ') + Math.abs(old.value).toFixed(1) + ' dB。'
    )
  }
  const digits = current.unit === '秒' ? 2 : 1
  return '上次' + current.label + '为 ' + old.value.toFixed(digits) + ' ' + current.unit + '。'
})
const factual = computed(() => {
  const r = result.value
  if (!r) return []
  const { minimum, ending } = pitchSummary(r.chart.f0_hz)
  const hz = (v: number | null) => (v == null ? '—' : Math.round(v))
  return [
    { label: '最低音高', value: hz(minimum), unit: 'Hz' },
    { label: '结束音高', value: hz(ending), unit: 'Hz' },
    { label: '分析选区', value: (r.selection.end_s - r.selection.start_s).toFixed(2), unit: '秒' }
  ]
})
</script>

<template>
  <section
    v-if="practice.status === 'completed' || practice.status === 'failed'"
    class="speech-feedback"
    aria-label="本次发音反馈"
  >
    <div class="score-view">
      <PronunciationGrade
        :result="result"
        :lesson="lesson"
        :disabled="busy"
        :previous="prior"
        :older="older?.result"
        :playhead="playhead"
        @seek="seek"
      >
        <template #guidance>
          <section ref="advicePanel" class="guidance">
            <h2 class="voice-section-title" data-section="AGENT COACH">智能体发音指导</h2>
            <section class="close-listen">
              <h3>{{ lesson?.title || headline }}</h3>
              <div class="coach-sentence" lang="en"><span v-for="(chunk, i) in promptPieces" :key="i" :class="{ anchor: i === 1 }">{{ chunk }}</span></div>
              <p v-if="lesson?.observation || (!lesson && observation)">{{ lesson?.observation || observation }}</p>
              <p v-if="difference" class="prior-value">{{ difference }}</p>
              <button
                :disabled="busy"
                class="focus-audio"
                type="button"
                @click="listen('current')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M6 4.5a1 1 0 0 1 1.53-.85l12 7.5a1 1 0 0 1 0 1.7l-12 7.5A1 1 0 0 1 6 19.5Z"
                  />
                </svg>
                <span>{{ source === 'current' ? '停止回听' : '回听整句' }}</span>
              </button>
            </section>
            <PronunciationCoach
              :key="practice.id"
              :exercise-id="exercise.id"
              :practice-id="practice.id"
              :auto-feedback="fresh"
              :disabled="busy"
              :instruction="instruction || exercise.tip"
              :plan="lesson?.advice"
              :focus-clips="lesson?.axes.find(axis => axis.code === lesson?.primary)?.clips"
              @seek="seek"
              @busy="emit('coachBusy', $event)"
              @feedback="emit('feedback')"
              @progress="emit('progress', $event)"
            />
            <slot name="synthesis" />
            <button
              type="button"
              class="read-again"
              :disabled="busy || retryDisabled"
              @click="emit('retry')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8" y="2" width="8" height="13" rx="4" />
                <path d="M5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-3 0h6" />
              </svg>
              重新跟读
            </button>
          </section>
        </template>
      </PronunciationGrade>
    </div>
    <section v-if="result" ref="comparisonPanel" class="listening" :aria-label="prior ? '前后对比' : '录音对照'">
      <div v-if="comparisonError" role="alert" class="compare-message failed">
        {{ comparisonError }}
        <button type="button" :disabled="busy || comparing" @click="emit('retryComparison')">
          重试对比
        </button>
      </div>
      <p v-else-if="comparing" class="compare-message" role="status">正在查找上次同条件录音…</p>
      <p v-if="playbackError" class="compare-message failed" role="alert">{{ playbackError }}</p>
      <ProsodyChart
        :key="practice.id"
        :result="result"
        :comparison="prior"
        :source="source"
        :media="media"
        :busy="busy"
        @play="listen"
        @seek="seek"
      />
      <dl class="reading-row">
        <div v-for="item in factual" :key="item.label">
          <dt>{{ item.label }}</dt>
          <dd>
            {{ item.value }} <span>{{ item.unit }}</span>
          </dd>
        </div>
      </dl>
      <details v-if="$slots.tools" class="extra-actions">
        <summary>录音工具</summary>
        <slot name="tools" />
      </details>
    </section>
    <PronunciationDashboard v-if="result" :key="practice.id" :result="result" :previous="prior" :older="older?.result" />
  </section>
</template>

<style scoped>
.speech-feedback {
  --gutter: var(--desk-inset, 22px);
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  color: var(--rl-ink);

  font-variant-numeric: tabular-nums;
  container-type: inline-size;
}
.score-view,
.listening,
.guidance {
  min-width: 0;
  padding-block: var(--gutter);
}
.score-view {
  width: 100%;
}
.listening,
.guidance {
  scroll-margin-top: 94px;
  margin-block: 12px 20px;
}
.guidance {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 15px var(--gutter);
  align-items: start;
}
.guidance .lesson {
  min-width: 0;


}
.guidance h2 {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 22px;
  line-height: 1.4;
  color: var(--rl-ink);
}
.compare-message {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  color: var(--rl-muted);
  margin: 0 0 10px;
}
.compare-message.failed {
  color: var(--rl-error);
}
@container (max-width: 820px) {
  .guidance {
    grid-template-columns: minmax(0, 1fr);
  }
  .guidance .lesson {
    border-left: none;
    padding-inline-start: 0;
  }
}
.close-listen {
  color: var(--rl-text);
  font-size: 16px;
  line-height: 1.65;
}
.close-listen h3 {
  margin: 0 0 6px;
  font-size: 18px;
  line-height: 1.45;
  color: var(--rl-ink);
}
.coach-sentence {
  margin: 10px 0 14px;
  font: 670 clamp(21px, 2cqw, 30px)/1.42 var(--rl-sans, sans-serif);
  color: var(--desk-ink);
  letter-spacing: -.025em;
}
.coach-sentence .anchor {
  color: var(--desk-accent);
  border-bottom: 2px solid currentColor;
  padding-bottom: 2px;
}
.close-listen p {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--desk-ink);
  overflow-wrap: anywhere;
}
.close-listen .prior-value {
  margin: 6px 0 0;
  font-size: 16px;
  color: var(--rl-muted);
}
.speech-feedback button:disabled {
  opacity: 0.6;
}
.speech-feedback .focus-audio,
.speech-feedback .read-again {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  padding: 10px 15px;
  cursor: pointer;
  min-height: 46px;
  border-radius: var(--rl-control);
  font: 600 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
  line-height: 1.5;
}
.speech-feedback .focus-audio {
  margin: 12px 0 0;
  color: var(--rl-ok);
  background: var(--rl-hover);
  border: 1px solid color-mix(in srgb, var(--rl-teal) 48%, var(--rl-line));
}
.speech-feedback .focus-audio svg {
  width: 19px;
  height: 19px;
  fill: currentColor;
}
.speech-feedback .focus-audio span:last-child {
  font-size: 15px;
  font-weight: 500;
}
.speech-feedback .focus-audio:hover {
  border-color: var(--rl-ok);
}
.speech-feedback .read-again {
  grid-column: -2 / -1;
  justify-self: end;
  min-height: 40px;
  width: fit-content;
  color: var(--desk-paper);
  background: var(--desk-accent);
  border: 1px solid var(--desk-accent);
}
.speech-feedback .read-again:not(:disabled):hover {
  background: color-mix(in srgb, var(--desk-accent) 86%, var(--rl-ink));
}
.speech-feedback .read-again:disabled {
  color: var(--rl-muted);
  background: var(--rl-raised);
  border-color: var(--rl-line);
}
.read-again svg {
  width: 22px;
  height: 22px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.9;
  stroke-linecap: round;
}
.reading-row {
  margin: 18px 0 0;
  padding: 17px 0 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-block: 12px 20px;
}
.reading-row > div + div {

  padding-left: clamp(14px, 4cqw, 26px);
}
.reading-row dt,
.reading-row span {
  margin: 0;
  color: var(--rl-muted);
  font-size: 16px;
  font-weight: 400;
}
.reading-row dd {
  margin: 4px 0 0;
  font-size: clamp(21px, 4.6cqw, 27px);
  font-weight: 650;
  color: var(--rl-ink);
  line-height: 1.3;
}
.extra-actions {
  margin-top: 16px;
}
.extra-actions summary,
.compare-message button {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  width: fit-content;
  min-height: 42px;
  padding: 8px 14px;
  border: 1px solid var(--rl-line);
  background: var(--rl-raised);
  border-radius: var(--rl-control);
  font: 580 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
  color: var(--rl-ok);
  list-style: none;
}
.extra-actions summary:hover,
.compare-message button:hover {
  border-color: var(--rl-ok);
  background: var(--rl-hover);
}
.extra-actions summary::-webkit-details-marker {
  display: none;
}
.extra-actions summary::before {
  content: '+';
  font-size: 18px;
  line-height: 1;
}
.extra-actions[open] summary::before {
  content: '−';
}
.extra-actions[open] summary {
  margin-bottom: 8px;
}
@container (max-width: 410px) {
  .speech-feedback .read-again {
    width: 100%;
  }
  .reading-row > div + div {
    padding-left: 8px;
  }
  .reading-row dd {
    font-size: clamp(18px, 6cqw, 21px);
  }
  .reading-row dd span {
    display: block;
  }
  .reading-row dt,
  .reading-row span {
    font-size: 15px;
  }
  .speech-feedback .focus-audio {
    padding-inline: 10px;
  }
}
@container (max-width: 275px) {
  .reading-row {
    grid-template-columns: 1fr;
    gap: 6px;
  }
  .reading-row > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
  }
  .reading-row > div + div {
    border-left: none;
    padding-left: 0;
  }
  .reading-row dd span {
    display: inline;
  }
}
</style>
