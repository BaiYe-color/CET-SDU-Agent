<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { motionAllowed } from '@/composables/studyMotion'
import TopologyStage from './TopologyStage.vue'

export type Step = {
  id: string
  status: string
  started_at: number
  finished_at?: number
  skill_version?: string
  message?: string
  validation?: string
  harness_version?: string
  substeps?: Step[]
}
export type TeachingState = { trace: Step[]; busy: boolean; status: string; error?: string }
type Entry = Omit<Step, 'started_at'> & { started_at?: number; combined?: boolean }
type StageStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'warning' | 'failed'
const props = defineProps<{
  trace: Step[]
  busy?: boolean
  status?: string
  startedAt?: number
  error?: string | null
  teachingState?: TeachingState
}>()
const emit = defineEmits<{ complete: [] }>()
const stages = [
  ['audio.decode', '读取录音', '将录音解码为可测量的声音信号。'],
  ['audio.quality', '检查音质', '检查录音时长、音量和有效发声。'],
  ['praat.extract', '提取音高', '逐帧测量基频，保留清音与停顿造成的断点。'],
  ['text.align', '定位单词', '按练习原文估计各个词在录音中的起止时间。'],
  ['prosody.features', '分析韵律', '提取时长、音高、音量和停顿信息。'],
  ['prosody.assess', '评估表现', '依据本题的发音目标核对测量结果。'],
  ['chart.validate', '检查曲线', '核对音高曲线与所选发音片段的对应关系。'],
  ['reference.compare', '对照示范', '核对所选示范与本次录音的分析条件。'],
  ['memory.update', '保存结果', '保存本次测量结果，并检查是否允许用于学习记忆。'],
  ['coach.permission', '权限校验', '核实录音、练习和对话的归属，并检查教学请求额度。'],
  ['coach.evidence', '计算证据', '从本次声学测量结果中提取可用于教学的证据。'],
  ['coach.skills', '加载规范', '读取本题的教学资料和反馈规范。'],
  ['coach.generate', '生成建议', '结合练习目标和可用证据整理发音建议。'],
  ['coach.validate', '核实建议', '核对讲解引用的测量证据，检查结论是否超出可判断的范围。'],
  ['coach.save', '保存建议', '将本次讲解和执行记录保存到对应练习。']
] as const
const labels = {
  completed: '已完成',
  running: '进行中',
  warning: '数据受限',
  failed: '失败',
  skipped: '跳过',
  pending: '尚未执行',
  interrupted: '进度中断'
}
const acousticSteps = 9
const lightInterval = 330
const fallback = ref(typeof WebGL2RenderingContext !== 'function')
const ready = ref(fallback.value)
const selected = ref('')
const illuminated = ref<string[]>([])
const replaying = ref(false)
const revealed = ref<string[]>([])
const active = computed(() => !!props.busy || !!props.teachingState?.busy)
const now = ref(Date.now() / 1000)
let clock: number | undefined
let lightTimer: number | undefined
let replayTimer: number | undefined

function interval(start?: number, end?: number) {
  if (
    start == null ||
    end == null ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end < start
  )
    return null
  return end - start
}
function duration(value: number, short = false) {
  if (value < 0.001) return short ? '<1 ms' : '不足 1 毫秒'
  if (value < 1) return Math.round(value * 1000) + (short ? ' ms' : ' 毫秒')
  return Number(value.toFixed(2)) + (short ? ' s' : ' 秒')
}
function phaseTime(trace: Step[], running: boolean, start?: number) {
  const from = start ?? trace[0]?.started_at
  const end = running
    ? now.value
    : [...trace].reverse().find((step) => step.finished_at != null)?.finished_at
  return interval(from, end)
}
const total = computed(() => {
  const measured = phaseTime(props.trace, !!props.busy, props.startedAt)
  const taught = phaseTime(props.teachingState?.trace ?? [], !!props.teachingState?.busy)
  return measured == null && taught == null ? null : (measured ?? 0) + (taught ?? 0)
})
const events = computed(() => {
  const combined = [...props.trace, ...(props.teachingState?.trace || [])]
  return combined.flatMap((entry): Entry[] => {
    if (entry.id !== 'coach.context') return [entry]
    if (entry.substeps?.length) return entry.substeps
    return [
      {
        id: 'coach.permission',
        status: 'skipped',
        combined: true,
        message: '旧记录没有单独计时，权限校验与证据计算的合计用时见下一步。'
      },
      {
        ...entry,
        id: 'coach.evidence',
        combined: true,
        message: '历史记录的权限校验与证据计算合并计时。' + (entry.message ?? '')
      }
    ]
  })
})
function stateOf(entry: Entry | undefined, teaching: boolean): StageStatus | 'interrupted' {
  if (!entry) return 'pending'
  const status = entry.status
  if (status === 'running') {
    const state = teaching ? props.teachingState?.status : props.status
    if (state === 'failed') return 'failed'
    if (state === 'interrupted' || !(teaching ? props.teachingState?.busy : props.busy))
      return 'interrupted'
    return 'running'
  }
  if (status === 'completed' || status === 'skipped' || status === 'failed' || status === 'warning')
    return status
  return 'pending'
}
const records = computed(() => {
  const latest = new Map(events.value.map((entry) => [entry.id, entry]))
  return stages.map(([id, label, role], index) => {
    const step = latest.get(id)
    const teaching = index >= acousticSteps
    const state = stateOf(step, teaching)
    const issue = teaching ? props.teachingState?.error : props.error
    let detail = step?.message || role
    if (state === 'failed') detail = step?.message || issue || '未收到具体原因，请重新尝试。'
    else if (state === 'interrupted') detail = issue || '进度更新中断，尚未确认这一步的结果。'
    else if (id === 'coach.validate') {
      if (step?.validation === 'local') detail = '本次采用与可用证据相符的本地练习建议。'
      else if (step?.validation === 'rejected') detail = '模型讲解未通过核验，已改用本地练习建议。'
      else if (step?.validation === 'validated') detail = '已对照实测证据核验模型讲解。'
    }
    return { id, label, role, index, step, state, detail }
  })
})
const history = computed(() =>
  records.value.filter((node) => node.step && node.state !== 'pending')
)
const live = computed(() => records.value.find((node) => node.state === 'running'))
const problem = computed(() => {
  const failure = records.value.find(
    (node) => node.state === 'failed' || node.state === 'interrupted'
  )
  if (failure)
    return { label: failure.label + ' · ' + labels[failure.state], detail: failure.detail }
  if (props.status === 'failed' || props.status === 'interrupted')
    return {
      label: props.status === 'failed' ? '录音分析未完成' : '分析进度中断',
      detail: props.error || '未收到具体步骤，请检查录音或重新获取进度。'
    }
  if (props.teachingState?.status === 'failed' || props.teachingState?.status === 'interrupted')
    return {
      label: '纠正建议未完成',
      detail: props.teachingState.error || '请在纠正建议处重试。'
    }
  return null
})
const visible = computed(() => (replaying.value ? revealed.value : illuminated.value))
const nodes = computed(() =>
  records.value.map((item) => {
    const { id, label, step, state } = item
    if (!step || !visible.value.includes(id))
      return { id, label, status: 'pending' as const, detail: item.role, value: undefined }
    const status: StageStatus = state === 'interrupted' ? 'warning' : state
    const elapsed = interval(
      step.started_at,
      step.finished_at ?? (state === 'running' ? now.value : undefined)
    )
    let value = elapsed == null ? undefined : duration(elapsed, true)
    if (step.combined) value = value ? '合计 ' + value : '合并记录'
    if (state === 'interrupted') value = '中断'
    return { id, label, status, detail: item.detail, value }
  })
)
const focused = computed(
  () =>
    nodes.value.find((node) => node.id === selected.value) ||
    nodes.value.find((node) => node.id === visible.value.at(-1))
)
const catchingUp = computed(
  () => !active.value && !problem.value && visible.value.length < history.value.length
)
const finished = computed(() =>
  props.status === 'completed' && props.teachingState?.status === 'completed' &&
  !active.value && !catchingUp.value && !replaying.value && !problem.value
)
let announced = false
watch(finished, (complete) => {
  if (complete && !announced) {
    announced = true
    emit('complete')
  }
}, { flush: 'post' })
const overview = computed(() => {
  if (replaying.value) return '步骤回看'
  if (problem.value) return '发音分析进度'
  if (live.value)
    return live.value.id === 'coach.permission' ? '正在校验权限' : '正在' + live.value.label
  if (props.status === 'queued') return '录音已提交，等待分析'
  if (active.value) return props.busy ? (props.status ? '正在分析录音' : '正在提交录音') : '正在生成纠正建议'
  if (catchingUp.value) return '本次分析过程'
  if (records.value.some((node) => node.state === 'warning')) return '部分数据受限'
  if (props.teachingState?.status === 'completed') return '分析与反馈已完成'
  return props.status === 'completed' ? '录音分析已完成' : '发音分析进度'
})
const processed = computed(() => {
  const done = records.value.filter(
    (item) =>
      visible.value.includes(item.id) &&
      (item.state === 'completed' || item.state === 'skipped' || item.state === 'warning')
  )
  const sound = done.filter((item) => item.index < acousticSteps).length
  return { sound, teaching: done.length - sound }
})

function stopReplay() {
  window.clearTimeout(replayTimer)
  replaying.value = false
  revealed.value = []
}
function inspect(id: string) {
  if (replaying.value) stopReplay()
  selected.value = id
}
function replay() {
  if (replaying.value) return stopReplay()
  if (active.value || !ready.value || !history.value.length || !motionAllowed.value) return
  settle()
  const sequence = history.value
  selected.value = ''
  revealed.value = []
  replaying.value = true
  function advance(index: number) {
    const item = sequence[index]
    if (!item) return stopReplay()
    revealed.value.push(item.id)
    const next = sequence[index + 1]
    const gap = interval(item.step?.started_at, next?.step?.started_at)
    const delay = next ? Math.max(500, Math.min(1400, 1000 * (gap ?? 0))) : 800
    replayTimer = window.setTimeout(() => advance(index + 1), delay)
  }
  advance(0)
}
function settle() {
  window.clearTimeout(lightTimer)
  lightTimer = undefined
  illuminated.value = history.value.map((node) => node.id)
}
function sceneReady() {
  if (ready.value) return
  ready.value = true
  if (motionAllowed.value) lightNext()
  else settle()
}
function unavailable() {
  fallback.value = true
  sceneReady()
}
function lightNext() {
  lightTimer = undefined
  const next = history.value.find((node) => !illuminated.value.includes(node.id))
  if (!next) return
  illuminated.value.push(next.id)
  lightTimer = window.setTimeout(lightNext, lightInterval)
}
watch(
  active,
  (running) => {
    window.clearInterval(clock)
    if (!running) return
    stopReplay()
    now.value = Date.now() / 1000
    clock = window.setInterval(() => {
      now.value = Date.now() / 1000
    }, 200)
  },
  { immediate: true }
)
watch(
  events,
  (entries, previous = []) => {
    if (replaying.value) stopReplay()
    const retained = new Set(
      previous
        .filter((old) =>
          entries.some((entry) => entry.id === old.id && entry.started_at === old.started_at)
        )
        .map((old) => old.id)
    )
    illuminated.value = illuminated.value.filter((id) => retained.has(id))
    if (!retained.has(selected.value)) selected.value = ''
    if (!illuminated.value.length) {
      window.clearTimeout(lightTimer)
      lightTimer = undefined
    }
    if (!motionAllowed.value || (problem.value && !active.value)) settle()
    else if (ready.value && lightTimer == null) lightNext()
  },
  { immediate: true }
)
watch(motionAllowed, (allowed) => {
  if (!allowed) {
    stopReplay()
    settle()
  }
})
onBeforeUnmount(() => {
  window.clearInterval(clock)
  window.clearTimeout(replayTimer)
  window.clearTimeout(lightTimer)
})
</script>

<template>
  <section
    class="workflow"
    aria-label="发音分析拓扑图"
    :data-state="problem ? 'failed' : active || catchingUp ? 'running' : 'done'"
    :data-lit="visible.length"
  >
    <div class="flow-head">
      <div class="flow-summary">
        <h3 role="status">{{ overview }}</h3>
        <span v-if="!teachingState && !busy && problem" class="flow-count"
          >{{ processed.sound }} / {{ acousticSteps }} 已处理</span
        >
        <span v-else class="flow-count">
          <span class="sound"><i />声学测量 {{ processed.sound }} / {{ acousticSteps }}</span>
          <span class="teaching"
            ><i />纠正建议 {{ processed.teaching }} / {{ stages.length - acousticSteps }}</span
          >
        </span>
      </div>
      <div v-if="total != null || history.length || $slots.actions" class="flow-actions">
        <span v-if="total != null" class="elapsed"
          >累计用时 <strong>{{ duration(total) }}</strong></span
        >
        <button
          v-if="ready && history.length && !active && motionAllowed"
          type="button"
          class="review-trace"
          :disabled="catchingUp && !replaying"
          @click="replay"
        >
          {{ replaying ? '结束回看' : '重看过程' }}
        </button>
        <slot name="actions" />
      </div>
    </div>
    <p v-if="problem && !replaying" class="flow-issue" role="alert">
      <strong>{{ problem.label }}</strong> {{ problem.detail }}
    </p>
    <TopologyStage
      v-if="!fallback"
      kind="speech"
      :nodes="nodes"
      :selected="selected"
      :motion="motionAllowed"
      @select="inspect"
      @ready="sceneReady"
      @unavailable="unavailable"
    />
    <template v-else>
      <ol class="flow-mesh" :class="{ still: !motionAllowed }" aria-label="发音分析步骤">
        <li
          v-for="(node, index) in nodes"
          :key="node.id"
          :data-stage="node.id"
          :aria-current="node.status === 'running' ? 'step' : undefined"
          :class="[
            node.status,
            {
              teaching: index >= acousticSteps,
              lit: node.status !== 'pending',
              current: focused?.id === node.id
            }
          ]"
        >
          <button
            type="button"
            :aria-pressed="selected === node.id"
            :aria-label="
              node.label + '，' + labels[node.status] + (node.value ? '，' + node.value : '')
            "
            @click="inspect(selected === node.id ? '' : node.id)"
          >
            <span class="agent-state">{{ index + 1 }}</span>
            <strong>{{ node.label }}</strong>
            <span class="step-time">{{ node.value || labels[node.status] }}</span>
          </button>
        </li>
      </ol>
      <div class="node-evidence">
        <template v-if="focused">
          <strong>{{ focused.label }} · {{ labels[focused.status] }}</strong>
          <span v-if="focused.value">{{ focused.value }}</span>
          <p>{{ focused.detail }}</p>
        </template>
        <p v-else>{{ active ? '正在等候实测数据…' : '暂无步骤详情。' }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped src="./agentWorkflowPorcelain.css"></style>
