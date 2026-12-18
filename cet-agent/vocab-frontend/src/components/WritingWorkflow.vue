<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch
} from 'vue'
import { motionAllowed } from '@/composables/studyMotion'
import {
  advanceWritingFlow,
  newWritingFlow,
  type WritingFlow,
  type WritingNodeMetric
} from '@/utils/writingFlow'

const TopologyStage = defineAsyncComponent(() => import('./TopologyStage.vue'))
const spatial = ref(typeof WebGL2RenderingContext === 'function')

const props = defineProps<{
  flow: WritingFlow
  running: boolean
  error: string
  finished: boolean
}>()

const nodes = [
  {
    id: 'precheck',
    title: '输入检查',
    note: '核对题目、正文语言和字数，判断作文是否可以评分。',
    icon: 'M14 3H5v18h14V8l-5-5v5h5M8 14l3 3 5-6'
  },
  {
    id: 'invalid',
    title: '输入复查',
    note: '输入检查未通过时，评审在这里结束。修改题目或正文后可以重新提交。',
    icon: 'M11 4H4v16h16v-7M17 3l4 4-10 10H7v-4zM14 6l4 4'
  },
  {
    id: 'calibrate',
    title: '评分标准',
    note: '按本次考试级别和题目要求，统一两组评审使用的评分标准。',
    icon: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8M7 4v4h4V4zM14 10v4h4v-4zM9 16v4h4v-4z'
  },
  {
    id: 'strict_rater',
    title: '严格评审组',
    note: '严格组独立评分三次，检查内容、表达和结构上的扣分依据。',
    icon: 'M4 19v-1a5 5 0 0 1 10 0v1M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M16 4a3 3 0 0 1 0 6M17 13q4 1 4 6'
  },
  {
    id: 'lenient_rater',
    title: '宽松评审组',
    note: '宽松组独立评分三次，寻找正文中支持得分的具体依据。',
    icon: 'M4 19v-1a5 5 0 0 1 10 0v1M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M16 4a3 3 0 0 1 0 6M17 13q4 1 4 6'
  },
  {
    id: 'reliability_gate',
    title: '一致性检查',
    note: '比较组内评分的离散程度和两组中位数的差距。首次分歧较大时会追加评审。',
    icon: 'M12 3v17m-5 0h10M4 6h16M6 6l-4 8a5 5 0 0 0 8 0L6 6m12 0-4 8a5 5 0 0 0 8 0l-4-8M2 14h8m4 0h8'
  },
  {
    id: 'additional_scoring',
    title: '追加评审',
    note: '两组各补充两次评分，再用全部评分重新检查一致性。',
    icon: 'M20 10A8 8 0 0 0 6 6L4 8m0-5v5h5M4 14a8 8 0 0 0 14 4l2-2m0 5v-5h-5'
  },
  {
    id: 'fuse',
    title: '一致性融合',
    note: '两组意见稳定时，取两组中位数的平均值并四舍五入，合并双方提供的证据。',
    icon: 'M4 4v3c0 5 8 3 8 9v5M20 4v3c0 5-8 3-8 9M2 2h4v4H2zM18 2h4v4h-4zM10 18h4v4h-4z'
  },
  {
    id: 'dispatch_review',
    title: '争议复核',
    note: '追加评分后仍有明显分歧时，同时请三位专家从原文中找出证据。',
    icon: 'M9 3h6v5H9zM3 16h5v5H3zM16 16h5v5h-5zM12 8v4m-6.5 4v-4h13v4'
  },
  {
    id: 'language_evidence',
    title: '语言专家',
    note: '提取词汇与语法证据，核对引用是否出自原文。',
    icon: 'M2 18 8 5l6 13M4 14h8m4-4q5-2 5 2v6m0-5h-3a2.5 2.5 0 1 0 0 5h3'
  },
  {
    id: 'task_content_evidence',
    title: '内容专家',
    note: '对照写作任务，查看主题是否切合题意、论据是否充分。',
    icon: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14M5 9h4m6 0h4M5 13h4m6 0h4'
  },
  {
    id: 'coherence_evidence',
    title: '连贯性专家',
    note: '检查段落顺序、论证结构，以及句子之间的衔接。',
    icon: 'M9 15l6-6M7 10l-3 3a5 5 0 0 0 7 7l3-3M17 14l3-3a5 5 0 0 0-7-7l-3 3'
  },
  {
    id: 'critic',
    title: '批评者复核',
    note: '核对三位专家的证据，查找遗漏及两组判断中可能过严或过宽之处。',
    icon: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0M15 15l6 6M7 11l2 2 4-5'
  },
  {
    id: 'chief_examiner',
    title: '主考官裁决',
    note: '主考官结合两组评分、原文证据和复核意见，给出最终分数。',
    icon: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 11l3 3 5-6'
  },
  {
    id: 'score_dimensions',
    title: '五维报告',
    note: '汇总内容、结构、词汇、语法和连贯性五项表现，形成最终评审报告。',
    icon: 'M4 3h16v18H4zM8 16v-4m4 4V8m4 8v-6'
  }
] as const

type NodeId = (typeof nodes)[number]['id']
const reviewNodes: NodeId[] = [
  'dispatch_review',
  'language_evidence',
  'task_content_evidence',
  'coherence_evidence',
  'critic',
  'chief_examiner'
]
const edges: [NodeId, NodeId][] = [
  ['precheck', 'calibrate'],
  ['precheck', 'invalid'],
  ['calibrate', 'strict_rater'],
  ['calibrate', 'lenient_rater'],
  ['strict_rater', 'reliability_gate'],
  ['lenient_rater', 'reliability_gate'],
  ['reliability_gate', 'additional_scoring'],
  ['additional_scoring', 'reliability_gate'],
  ['reliability_gate', 'fuse'],
  ['reliability_gate', 'dispatch_review'],
  ['dispatch_review', 'language_evidence'],
  ['dispatch_review', 'task_content_evidence'],
  ['dispatch_review', 'coherence_evidence'],
  ['language_evidence', 'critic'],
  ['task_content_evidence', 'critic'],
  ['coherence_evidence', 'critic'],
  ['critic', 'chief_examiner'],
  ['chief_examiner', 'score_dimensions'],
  ['fuse', 'score_dimensions']
]

const selected = ref<NodeId | null>(null)
function selectStageNode(id: string) {
  if (replaying.value) stopReplay()
  selected.value = nodes.find((node) => node.id === id)?.id ?? null
}
function useFallback() {
  selected.value = null
  spatial.value = false
}
const panel = ref<HTMLElement>()
const report = ref<HTMLElement | null>(null)
const expanded = ref(false)
const motionPaused = ref(false)
const canvas = ref<HTMLElement>()
const inspector = ref<HTMLElement>()
const selectedNode = computed(() => nodes.find((node) => node.id === selected.value))
const motion = computed(() => !motionPaused.value && motionAllowed.value)
const shown = shallowRef<WritingFlow>(newWritingFlow())
const frames: WritingFlow[] = []
const history = shallowRef<WritingFlow[]>([])
const replaying = ref(false)
let stageReady = false
let timer: number | undefined
let replayTimer: number | undefined
let earliest = 0
let releaseView: (() => void) | undefined

function stopReplay() {
  window.clearTimeout(replayTimer)
  if (!replaying.value) return
  replaying.value = false
  shown.value = props.flow
  releaseView?.()
}
function replay() {
  if (replaying.value) return stopReplay()
  if (!canReplay.value) return
  selected.value = null
  replaying.value = true
  let index = 0
  function next() {
    const frame = history.value[index++]
    if (!frame || frame === props.flow) return stopReplay()
    shown.value = frame
    replayTimer = window.setTimeout(next, 600)
  }
  next()
  nextTick(followStage)
}
function clearFrames() {
  window.clearTimeout(timer)
  stopReplay()
  history.value = []
  timer = undefined
  frames.length = 0
  earliest = 0
}
function advanceStage() {
  if (!stageReady || timer !== undefined || !frames.length) return
  const delay = earliest - performance.now()
  if (delay > 1) {
    timer = window.setTimeout(() => {
      timer = undefined
      advanceStage()
    }, Math.ceil(delay))
    return
  }
  shown.value = frames.shift()!
  if (history.value.length) history.value = [...history.value, shown.value]
  earliest = performance.now() + Math.max(300, 440 - frames.length * 12)
  advanceStage()
}
function startStage() {
  stageReady = true
  if (shown.value.waiting.length) earliest = performance.now() + 380
  advanceStage()
}
function enqueue(flow: WritingFlow) {
  let previous = frames.at(-1) ?? shown.value
  const rechecking =
    flow.completed.includes('additional_scoring') && previous.waiting.includes('additional_scoring')
  let offset = previous.completed.length - (rechecking ? 1 : 0)
  if (previous.completed.slice(0, offset).some((id, i) => flow.completed[i] !== id)) {
    clearFrames()
    previous = shown.value = newWritingFlow()
    offset = 0
  }
  for (const id of flow.completed.slice(offset, -1)) {
    previous = advanceWritingFlow(previous, id, {
      precheck: { eligible: flow.route !== 'invalid' },
      reliability: { stable: flow.route === 'fusion' }
    })
    previous.metrics = flow.metrics
    frames.push(previous)
  }
  frames.push(flow)
  advanceStage()
}
watch(
  [() => props.flow, spatial, motion, () => props.error],
  ([flow, enabled, animate, error]) => {
    if (replaying.value) clearFrames()
    if (!enabled || !animate || error || !flow.completed.length) {
      clearFrames()
      shown.value = flow
      if (enabled && animate && !error && props.running && flow.waiting.includes('precheck')) {
        history.value = [flow]
        if (stageReady) earliest = performance.now() + 380
      }
    } else if (flow !== (frames.at(-1) ?? shown.value)) {
      enqueue(flow)
    }
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  clearFrames()
  releaseView?.()
})
const began = computed(
  () => props.running || props.finished || !!props.error || props.flow.completed.length > 0
)
function hasGrade(flow: WritingFlow) {
  return (
    flow.route !== 'invalid' &&
    ['fuse', 'chief_examiner'].some(
      (id) => flow.completed.includes(id) && flow.metrics?.[id]?.some((m) => m.kind === 'score')
    )
  )
}
const settled = computed(() => props.finished && shown.value === props.flow)
const graded = computed(() => hasGrade(props.flow))
const canReplay = computed(
  () =>
    motion.value &&
    spatial.value &&
    !props.running &&
    !props.error &&
    graded.value &&
    history.value.length > 1 &&
    (settled.value || replaying.value)
)
const status = computed(() =>
  replaying.value
    ? '步骤回看'
    : props.error
      ? '评审中断'
      : props.finished
        ? props.flow.route === 'invalid'
          ? '需修改输入'
          : graded.value || props.flow.completed.includes('score_dimensions')
            ? '报告已完成'
            : '未收到总分'
        : props.running
          ? '协作评审中'
          : '准备就绪'
)
const labels = {
  pending: '尚未执行',
  active: '评审中',
  completed: '已完成',
  skipped: '未执行',
  interrupted: '已中断',
  partial: '分项暂缺',
  unrated: '总分暂缺',
  invalid: '未通过'
}
function state(id: NodeId) {
  const { completed, waiting, route, metrics } = shown.value
  if (waiting.includes(id) && props.error) return 'interrupted'
  if (
    (id === 'fuse' || id === 'chief_examiner') &&
    (completed.includes(id) || (settled.value && waiting.includes(id))) &&
    !metrics?.[id]?.length
  )
    return 'unrated'
  if (
    id === 'score_dimensions' &&
    route !== 'invalid' &&
    (completed.includes(id) || settled.value)
  ) {
    if (!hasGrade(shown.value)) return 'unrated'
    if (metrics?.score_dimensions?.length !== 5) return 'partial'
  }
  if (waiting.includes(id)) return settled.value ? 'interrupted' : 'active'
  if (completed.includes(id)) return id === 'invalid' ? 'invalid' : 'completed'
  if (
    settled.value ||
    route === 'invalid' ||
    (id === 'invalid' && completed.includes('precheck')) ||
    (route === 'fusion' && (reviewNodes.includes(id) || id === 'additional_scoring')) ||
    (route === 'review' && id === 'fuse')
  )
    return 'skipped'
  return 'pending'
}
const stageStates = {
  pending: 'pending',
  active: 'running',
  completed: 'completed',
  skipped: 'skipped',
  interrupted: 'failed',
  partial: 'warning',
  unrated: 'warning',
  invalid: 'warning'
} as const
type StageStatus = (typeof stageStates)[keyof typeof stageStates]

function reading(id: NodeId, metrics: WritingNodeMetric[]) {
  if (!metrics.length) return
  if (id === 'strict_rater' || id === 'lenient_rater') {
    return metrics.map((metric) => metric.value.split(' / ')[0]).join(' · ')
  }
  if (id === 'reliability_gate') {
    const gap = metrics.find((metric) => metric.label === '组间分差')
    return gap ? '分差 ' + gap.value : undefined
  }
  if (id === 'additional_scoring') return '补评 ' + metrics.length + ' 次'
  if (id === 'score_dimensions') return metrics.length + ' 项评分'
  if (id.endsWith('_evidence')) return metrics[0].value + '证据'
  return metrics[0].value
}
function describeMetric(metric: WritingNodeMetric) {
  const label = metric.label.replace(/^(评审|严格|宽松) (\d+)$/, '$1第 $2 次')
  return label + ' ' + metric.value
}
const stageNodes = computed(() =>
  nodes.map(({ id, title, note }) => {
    const phase = state(id)
    const status = stageStates[phase]
    if (phase === 'partial' || phase === 'unrated') {
      const detail =
        phase === 'partial'
          ? '没有收到完整的五维评分，已保留本次总分和评审意见。'
          : '没有收到有效总分，本次无法展示评分。'
      return { id, label: title, status, detail, value: labels[phase] }
    }
    const metrics = status === 'completed' ? (shown.value.metrics?.[id] ?? []) : []
    const summary = metrics.map(describeMetric).join('，')
    const detail = summary ? note + '\n' + summary + '。' : note
    return { id, label: title, status, detail, value: reading(id, metrics) }
  })
)
function edgeState(from: NodeId, to: NodeId): StageStatus {
  const before = stageStates[state(from)]
  const after = stageStates[state(to)]
  if (before === 'skipped' || after === 'skipped') return 'skipped'
  if (shown.value.completed.includes('additional_scoring')) {
    if (from === 'reliability_gate' && to === 'additional_scoring') return 'completed'
    if (to === 'reliability_gate' && from !== 'additional_scoring' && before === 'completed')
      return 'completed'
  }
  return before === 'completed' ? after : 'pending'
}
const stageLinks = computed(() =>
  edges.map(([from, to]) => ({ from, to, status: edgeState(from, to) }))
)
const layers = computed(() => {
  const groups: { name: string; ids: NodeId[] }[] = [
    {
      name: '独立评分',
      ids: ['precheck', 'calibrate', 'strict_rater', 'lenient_rater']
    },
    {
      name: '分歧判断',
      ids: ['reliability_gate', 'additional_scoring', 'fuse']
    },
    {
      name: shown.value.route === 'fusion' ? '报告生成' : '评审结论',
      ids: [...reviewNodes, 'score_dimensions']
    }
  ]
  return groups.map(({ name, ids }) => {
    const states = ids.map(state)
    const total = states.filter((value) => value !== 'skipped').length
    const warning = states.find((value) => value === 'unrated' || value === 'partial')
    const count = states.filter((value) =>
      ['completed', 'partial', 'unrated'].includes(value)
    ).length
    const interrupted =
      states.includes('interrupted') ||
      (ids.includes('precheck') && shown.value.route === 'invalid')
    const active = states.includes('active')
    const complete = total > 0 && total === count && !interrupted && !warning
    const text = !total
      ? '本次未执行'
      : interrupted
        ? shown.value.route === 'invalid'
          ? '请检查输入'
          : '已中断'
        : warning
          ? labels[warning]
          : complete
            ? '已完成'
            : active || count
              ? count + ' / ' + total
              : ''
    return {
      name,
      active,
      interrupted,
      warning,
      complete,
      text,
      progress: total ? count / total : 0
    }
  })
})
const routeText = computed(() => {
  const { route, waiting, completed } = shown.value
  if (props.error) return '评审已中断'
  if (route === 'invalid') return '请检查题目和正文后重新提交'
  if (state('score_dimensions') === 'unrated') return '没有收到有效总分，请重新提交评审。'
  if (state('score_dimensions') === 'partial') return '分项暂缺。'
  if (route === 'fusion') return '两组评分接近，已采用融合评分'
  if (route === 'review') return '追加评分后仍有分歧，进入专家复核'
  if (waiting.includes('additional_scoring')) return '两组评分有分歧，每组追加两次评分'
  if (waiting.includes('reliability_gate') && completed.includes('additional_scoring'))
    return '已补充评分，重新检查一致性'
  if (spatial.value) return ''
  return began.value ? completed.length + ' 个节点已完成' : ''
})

type Box = {
  left: number
  right: number
  top: number
  bottom: number
  x: number
  y: number
}
type Point = [number, number]
const bounds = ref<Partial<Record<NodeId, Box>>>({})
const size = ref({ width: 0, height: 0, narrow: false })
const inspectorStyle = ref({ left: '0px', top: '0px' })

function elbow(points: Point[]) {
  let path = 'M' + points[0].join(',')
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i]
    const [px, py] = points[i - 1]
    const [nx, ny] = points[i + 1]
    const radius = Math.min(10, Math.hypot(px - x, py - y) / 2, Math.hypot(nx - x, ny - y) / 2)
    const point = (a: number, b: number) =>
      [x + Math.sign(a - x) * radius, y + Math.sign(b - y) * radius].join(',')
    path += 'L' + point(px, py) + 'Q' + x + ',' + y + ' ' + point(nx, ny)
  }
  return path + 'L' + points[points.length - 1].join(',')
}

function line(from: NodeId, to: NodeId) {
  const box = bounds.value
  const a = box[from]!,
    b = box[to]!
  const { width, narrow } = size.value
  const gap = (y1: number, y2: number) => (y1 + y2) / 2
  const rowGap = (first: Box, second: Box) => {
    const rows = Object.values(box)
    const end = Math.max(...rows.filter((r) => Math.abs(r.y - first.y) < 1).map((r) => r.bottom))
    const start = Math.min(...rows.filter((r) => Math.abs(r.y - second.y) < 1).map((r) => r.top))
    return gap(end, start)
  }
  if (from === 'additional_scoring' || to === 'additional_scoring') {
    const side = from === 'additional_scoring' ? 1 : -1
    const sign = a.x < b.x ? 1 : -1
    const y = a.y + side * 6
    return elbow([
      [sign > 0 ? a.right : a.left, y],
      [sign > 0 ? b.left : b.right, y]
    ])
  }
  if (Math.abs(a.y - b.y) < 1)
    return elbow([
      [a.right, a.y],
      [b.left, b.y]
    ])
  if (narrow && from === 'dispatch_review') {
    const y = rowGap(a, box.language_evidence!) + 4
    const lane = width * 0.102
    return elbow([
      [a.x, a.bottom],
      [a.x, y],
      [lane, y],
      [lane, b.y],
      [b.left, b.y]
    ])
  }
  if (narrow && to === 'critic') {
    const y = gap(box.coherence_evidence!.bottom, b.top)
    const lane = width * 0.922
    return elbow([
      [a.right, a.y],
      [lane, a.y],
      [lane, y],
      [b.x, y],
      [b.x, b.top]
    ])
  }
  if (narrow && from === 'fuse') {
    const lane = width * 0.016
    return elbow([
      [a.x, a.bottom],
      [a.x, a.bottom + 9],
      [lane, a.bottom + 9],
      [lane, b.y],
      [b.left, b.y]
    ])
  }
  if (Math.abs(a.x - b.x) < 1)
    return elbow([
      [a.x, a.bottom],
      [b.x, b.top]
    ])
  const y = rowGap(
    from === 'fuse' ? box.chief_examiner! : a,
    to === 'fuse' ? box.dispatch_review! : b
  )
  return elbow([
    [a.x, a.bottom],
    [a.x, y],
    [b.x, y],
    [b.x, b.top]
  ])
}
const links = computed(() => {
  if (!size.value.width) return []
  return stageLinks.value
    .map(({ from, to, status }) => {
      const broken = status === 'failed' || status === 'warning'
      const traveling = status === 'running'
      const lit = status === 'completed'
      const skipped = status === 'skipped'
      const optional =
        to === 'invalid' || to === 'additional_scoring' || from === 'additional_scoring'
      const rank = broken || traveling ? 3 : lit ? 2 : skipped ? 0 : 1
      return {
        from,
        to,
        rank,
        d: line(from, to),
        classes: { broken, traveling, lit, skipped, optional }
      }
    })
    .sort((a, b) => a.rank - b.rank)
})

const conditions = computed(() => {
  const { width, narrow } = size.value
  if (!width || narrow) return []
  const b = bounds.value
  const checks = b.reliability_gate!
  const extra = b.additional_scoring!
  const branch = b.dispatch_review!
  const review = Math.max(checks.bottom, extra.bottom)
  return [
    {
      id: 'calibrate',
      text: '输入有效',
      x: (b.precheck!.right + b.calibrate!.left) / 2,
      y: b.calibrate!.y
    },
    {
      id: 'additional_scoring',
      text: '补评后再查',
      x: (extra.right + checks.left) / 2,
      y: checks.y
    },
    { id: 'fuse', text: '评分稳定', x: b.fuse!.x, y: branch.y },
    {
      id: 'dispatch_review',
      text: '分歧持续',
      x: branch.x + 54,
      y: (review + branch.top) / 2
    }
  ] as const
})

function placeInspector() {
  if (!inspector.value || !selected.value) return
  const anchor = bounds.value[selected.value]
  if (!anchor) return
  const { offsetWidth: w, offsetHeight: h } = inspector.value
  const { width, height } = size.value
  const left = Math.max(0, Math.min(width - w, anchor.x - w / 2))
  const top =
    anchor.bottom + 10 + h <= height ? anchor.bottom + 10 : Math.max(0, anchor.top - h - 10)
  inspectorStyle.value = { left: left + 'px', top: top + 'px' }
}
function measure() {
  const root = canvas.value
  if (!root) return
  const frame = root.getBoundingClientRect()
  if (!frame.width || !frame.height) return
  const boxes: Partial<Record<NodeId, Box>> = {}
  for (const node of root.querySelectorAll<HTMLElement>('[data-node]')) {
    const rect = node.getBoundingClientRect()
    const left = rect.left - frame.left,
      top = rect.top - frame.top
    boxes[node.dataset.node as NodeId] = {
      left,
      top,
      right: left + rect.width,
      bottom: top + rect.height,
      x: left + rect.width / 2,
      y: top + rect.height / 2
    }
  }
  bounds.value = boxes
  size.value = {
    width: frame.width,
    height: frame.height,
    narrow: Math.abs(boxes.precheck!.y - boxes.calibrate!.y) > 1
  }
  placeInspector()
}

function closeInspector() {
  if (!selected.value) return
  canvas.value
    ?.querySelector<HTMLElement>('[data-node="' + selected.value + '"]')
    ?.focus({ preventScroll: true })
  selected.value = null
}
function outside(event: Event) {
  const target = event.target as HTMLElement
  if (!inspector.value?.contains(target) && !target.closest?.('[data-node]')) selected.value = null
}
function locate(target?: HTMLElement | null) {
  releaseView?.()
  stopReplay()
  const wrap = panel.value?.closest<HTMLElement>('.writing-wrap')
  if (!target || !wrap?.contains(target) || wrap.scrollHeight <= wrap.clientHeight) return
  const top = target.getBoundingClientRect().top - wrap.getBoundingClientRect().top
  wrap.scrollTo?.({
    top: wrap.scrollTop + top - 12,
    behavior: motion.value ? 'smooth' : 'auto'
  })
}
function followStage() {
  releaseView?.()
  const root = panel.value
  const wrap = root?.closest<HTMLElement>('.writing-wrap')
  if (!root || !wrap) return
  if (!spatial.value) return locate(root)
  const start = performance.now()
  const initial = wrap.scrollTop
  let frame = 0
  function align() {
    frame = 0
    if (!root || !wrap) return
    const box = root.getBoundingClientRect()
    const model = root.querySelector('.topology')?.getBoundingClientRect()
    const height = wrap.clientHeight
    const space = model ? height - (model.bottom - box.top) : 24
    const margin = Math.max(
      0,
      Math.min(12, Math.max(4, space / 2), (height - (model?.height ?? 0)) / 2)
    )
    const controls = root.querySelector('.review-actions')?.getBoundingClientRect()
    const top = model
      ? Math.max(
          box.top - margin,
          Math.min(model.top, model.bottom - height + margin, (controls?.top ?? Infinity) - 4)
        )
      : box.top - margin
    const goal = Math.max(
      0,
      Math.min(wrap.scrollHeight - height, wrap.scrollTop + top - wrap.getBoundingClientRect().top)
    )
    const t = motion.value ? Math.min(1, (performance.now() - start) / 340) : 1
    const next = goal + (initial - goal) * (1 - t) ** 3
    if (Math.abs(wrap.scrollTop - next) > 1) wrap.scrollTop = next
    if (t < 1) schedule()
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(align)
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
  const layout = root.parentElement?.querySelector('.writing-layout')
  if (layout) observer?.observe(layout)
  observer?.observe(root)
  observer?.observe(wrap)
  const controller = new AbortController()
  function release() {
    cancelAnimationFrame(frame)
    observer?.disconnect()
    controller.abort()
    releaseView = undefined
  }
  for (const event of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
    wrap.addEventListener(event, release, { passive: true, signal: controller.signal })
  }
  releaseView = release
  schedule()
}
function findReport() {
  const result = panel.value?.closest('.writing-page')?.querySelector<HTMLElement>('.result-panel')
  report.value =
    props.finished && !props.error && graded.value && result?.getClientRects().length
      ? result
      : null
}
onMounted(findReport)
watch(
  canvas,
  (root, _, onCleanup) => {
    if (!root) return
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(root)
    for (const node of root.querySelectorAll('[data-node]')) observer?.observe(node)
    measure()
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', measure)
    onCleanup(() => {
      observer?.disconnect()
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', measure)
    })
  },
  { flush: 'post' }
)
watch(
  [expanded, selected, () => props.flow],
  () => {
    if (canvas.value) nextTick(measure)
  },
  { deep: true }
)
watch(() => [props.finished, props.error, graded.value], findReport, {
  flush: 'post'
})
watch(
  () => props.running,
  (running) => {
    if (running && props.flow.waiting.includes('precheck')) {
      selected.value = null
      followStage()
    }
  },
  { flush: 'post' }
)
watch([settled, () => props.error, spatial], ([done, error, enabled], _, cleanup) => {
  if (error || !enabled) releaseView?.()
  else if (done && !replaying.value) {
    const end = window.setTimeout(() => releaseView?.(), 460)
    cleanup(() => window.clearTimeout(end))
  }
})
</script>

<template>
  <section
    ref="panel"
    class="writing-workflow"
    :class="{
      'motion-paused': !motion,
      'large-view': expanded,
      'has-stage': spatial
    }"
    aria-label="作文多智能体协作流程"
    @keydown.esc="replaying ? stopReplay() : !spatial && closeInspector()"
  >
    <div class="review-overview">
      <header class="collaboration-head">
        <div class="review-title">
          <h2>多智能体协作评审</h2>
          <span
            class="collaboration-status"
            :class="{
              busy: running && !error,
              failed: !!error || flow.route === 'invalid',
              ready: finished && graded && !replaying,
              reviewing: replaying,
              warning: finished && !graded && flow.route !== 'invalid'
            }"
            role="status"
          >
            <i aria-hidden="true"></i>{{ status }}
          </span>
          <div v-if="report || canReplay" class="review-actions">
            <button v-if="report" type="button" class="show-report" @click="locate(report)">
              查看报告
            </button>
            <button
              v-if="canReplay"
              type="button"
              class="review-trace"
              :aria-pressed="replaying"
              @click="replay"
            >
              {{ replaying ? '结束回看' : '重看过程' }}
            </button>
          </div>
        </div>
        <div class="graph-tools" role="group" aria-label="流程图显示设置">
          <button
            type="button"
            :disabled="!motionAllowed"
            :aria-pressed="motion"
            @click="motionPaused = !motionPaused"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 12h3l3-8 5 16 3-8h4" /></svg
            >动效{{ motion ? '开' : '关' }}
          </button>
          <div v-if="!spatial">
            <button
              type="button"
              :aria-pressed="!expanded"
              @click="expanded = false"
              aria-label="流程图恢复全景"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4M8 8h8v8H8z" /></svg
              >全景
            </button>
            <button
              type="button"
              :aria-pressed="expanded"
              @click="expanded = true"
              aria-label="放大流程图"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10" cy="10" r="7" />
                <path d="M15 15l6 6M7 10h6m-3-3v6" /></svg
              >放大
            </button>
          </div>
        </div>
      </header>

      <ol class="review-layers" aria-label="分层评审进度">
        <li
          v-for="(layer, index) in layers"
          :key="index"
          :class="{
            ongoing: layer.active,
            arrived: layer.complete,
            warning: layer.warning,
            stopped: layer.interrupted
          }"
        >
          <span class="layer-meter">
            <svg viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="15" />
              <circle
                cx="18"
                cy="18"
                r="15"
                :stroke-dasharray="layer.progress * 94.25 + ' 94.25'"
              />
            </svg>
            {{ index + 1 }}
          </span>
          <span class="layer-caption">
            <strong>{{ layer.name }}</strong>
            <span v-if="layer.text">{{ layer.text }}</span>
          </span>
        </li>
      </ol>
    </div>

    <TopologyStage
      v-if="spatial"
      kind="writing"
      :nodes="stageNodes"
      :links="stageLinks"
      :selected="selected || ''"
      :motion="motion"
      @ready="startStage"
      @select="selectStageNode"
      @unavailable="useFallback"
    />
    <div v-else class="review-map">
      <div
        ref="canvas"
        class="writing-flow-canvas"
        :style="{ '--diagram-width': expanded ? '1225px' : '980px' }"
        role="group"
        aria-label="评审流程图"
      >
        <svg
          v-if="size.width"
          class="review-connectors"
          :viewBox="'0 0 ' + size.width + ' ' + size.height"
          aria-hidden="true"
        >
          <g v-for="link in links" :key="link.from + '-' + link.to">
            <path
              :data-from="link.from"
              :data-to="link.to"
              :d="link.d"
              :class="link.classes"
              :pathLength="link.classes.lit ? 100 : undefined"
            />
            <circle v-if="motion && link.classes.traveling" r="3.2" class="runner">
              <animateMotion :path="link.d" dur="1.05s" repeatCount="indefinite" />
            </circle>
          </g>
          <text
            v-for="item in conditions"
            :key="item.id"
            v-show="state(item.id) !== 'skipped'"
            :x="item.x"
            :y="item.y"
            text-anchor="middle"
            dominant-baseline="central"
            class="decision-note"
            :class="{
              taken: state(item.id) === 'completed',
              underway: state(item.id) === 'active'
            }"
          >
            {{ item.text }}
          </text>
        </svg>
        <button
          v-for="node in nodes"
          :key="node.id"
          type="button"
          class="writing-flow-node"
          :class="[state(node.id), { selected: selected === node.id }]"
          :data-node="node.id"
          :aria-label="node.title + '，' + labels[state(node.id)] + '，查看节点详情'"
          :aria-pressed="selected === node.id"
          :aria-expanded="selected === node.id"
          @click="selected = selected === node.id ? null : node.id"
        >
          <span class="node-name">
            <svg class="node-seal" viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="state(node.id) === 'completed'" d="M4 12l5 5 11-11" />
              <path v-else-if="state(node.id) === 'skipped'" d="M6 12h12" />
              <path
                v-else-if="
                  ['interrupted', 'invalid', 'partial', 'unrated'].includes(state(node.id))
                "
                d="M12 6v7m0 4v.5M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20z"
              />
              <path v-else-if="state(node.id) === 'active'" d="M12 3a9 9 0 1 1-9 9" />
              <path v-else :d="node.icon" />
            </svg>
            <strong>{{ node.title }}</strong>
          </span>
          <span v-if="['partial', 'unrated'].includes(state(node.id))" class="incomplete-score">
            {{ labels[state(node.id)] }}
          </span>
          <span
            v-else-if="flow.metrics?.[node.id]?.length"
            class="node-metrics"
            :aria-label="node.title + '的实际结果'"
          >
            <span
              v-for="metric in flow.metrics[node.id]"
              :key="metric.label"
              :title="metric.label + ' ' + metric.value"
              :aria-label="metric.label + ' ' + metric.value"
              :class="'node-metric-' + metric.kind"
            >
              <span v-if="!node.id.endsWith('_rater')" class="metric-label">{{
                metric.label
              }}</span>
              <b v-if="metric.kind === 'score'"
                >{{ metric.value.split(' / ')[0]
                }}<span class="score-base" v-text="metric.value.slice(metric.value.indexOf(' / '))"
              /></b>
              <b v-else>{{ metric.value }}</b>
            </span>
          </span>
        </button>
        <aside
          v-if="selectedNode"
          ref="inspector"
          class="node-inspector"
          :style="inspectorStyle"
          role="status"
        >
          <div class="detail-header">
            <strong>{{ selectedNode.title }}</strong>
            <span>{{ labels[state(selectedNode.id)] }}</span>
            <button type="button" aria-label="关闭节点详情" @click="closeInspector">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <p>{{ selectedNode.note }}</p>
          <div v-if="flow.metrics?.[selectedNode.id]?.length" class="inspector-metrics">
            <span v-for="item of flow.metrics[selectedNode.id]" :key="item.label"
              >{{ item.label }} <b>{{ item.value }}</b></span
            >
          </div>
        </aside>
      </div>
    </div>
    <footer v-if="routeText" class="collaboration-foot">
      <span aria-live="polite">{{ routeText }}</span>
      <div v-if="!spatial" class="workflow-legend" aria-label="节点状态">
        <span><i class="active"></i>评审中</span>
        <span><i class="completed"></i>已完成</span>
        <span v-if="began"><i class="bypassed"></i>未执行</span>
        <span v-if="error || flow.route === 'invalid'"
          ><i class="fault"></i>{{ error ? '已中断' : '未通过' }}</span
        >
      </div>
    </footer>
  </section>
</template>

<style scoped src="./writingWorkflow.css"></style>
