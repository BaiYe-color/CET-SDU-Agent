<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { motionAllowed } from '@/composables/studyMotion'
import { personal, type Feedback, type Overview, type Plan, type SessionOptions } from '@/api/personal'
import { modules, orderedMetrics, statuses, taskTypes, useTask } from './overview'
import FactRows from './FactRows.vue'

const props = defineProps<{ data: Overview, options: SessionOptions, busy: boolean }>()
const emit = defineEmits<{
  (e:'updated', notice: string): void
  (e:'profile', metric?: string): void
  (e:'history'): void
  (e:'settings'): void
}>()

const ribbon = computed(() => {
  const moving = motionAllowed.value
  return Array.from({ length: 21 }, (_, index) => {
    const i = index + 1
    const path = `M5 ${50 + i * 2} Q58 ${10 - i * 1.6} 78 69 T156 ${85 - i * 2}`
    if (!moving) return { path, values: '' }
    const frames = Array.from({ length: 24 }, (_, frame) => {
      const phase = frame * Math.PI / 12
      const wave = phase - index * .045
      const start = 50 + i * 2 + 9 * Math.sin(wave)
      const crestX = 58 + 6 * Math.cos(wave - 1.2)
      const crestY = 10 - i * 1.6 + 15 * Math.sin(wave - 1.25)
      const foldX = 78 + 6 * Math.sin(phase - 1.7)
      const foldY = 69 + 4 * Math.sin(phase - 2.8)
      const end = 85 - i * 2 + 9 * Math.sin(wave - 5.4)
      return `M5 ${start.toFixed(2)} Q${crestX.toFixed(2)} ${crestY.toFixed(2)} ${foldX.toFixed(2)} ${foldY.toFixed(2)} T154 ${end.toFixed(2)}`
    })
    return { path, values: [...frames, frames[0]].join(';') }
  })
})

const level = props.data.level
const pick = ref('')
const tasks = computed(() => {
  const list = props.data.recommendation ? [props.data.recommendation, ...props.data.alternatives] : props.data.alternatives
  return list.filter(task => task.minutes <= props.data.minutes)
})
const next = computed(() => tasks.value.find(task => task.id === pick.value) ?? tasks.value[0])
const alternatives = computed(() => tasks.value.filter(task => task.id !== next.value?.id).slice(0,2))
const records = computed(() => next.value?.evidence ?? props.data.recent.filter(row => next.value?.evidence_ids?.includes(row.id)))
const tracking = computed(() => props.data.settings.settings.tracking)
const highlights = computed(() => {
  const selected = new Set<string>()
  return orderedMetrics(props.data.metrics).filter(m => {
    if (selected.has(m.module)) return false
    selected.add(m.module)
    return true
  }).slice(0,4)
})
const followupLabels = { waiting:'等待复测', due:'今日可复测', verified:'已复测', expired:'待重新安排' }
const showAll = ref(false)
const followups = computed(() => {
  const rank = { due:0, waiting:1, verified:2, expired:3 }
  const rows = [...props.data.followups].sort((a,b) => rank[a.status] - rank[b.status])
  return showAll.value ? rows : rows.slice(0, 4)
})

const { launch, launchError, pending } = useTask(level, () => next.value, () => props.data.settings.settings.tracking)
const explanation = ref(false)
const feedbackError = ref('')
const sending = ref(false)
const disabled = computed(() => props.busy || sending.value || pending.value)
const focus = ref<HTMLElement>()
watch(() => next.value?.id, () => {
  explanation.value = false
  feedbackError.value = ''
})
async function feedback(action: Feedback){
  if (disabled.value || !next.value) return
  if (!tracking.value) {
    if (action === 'skip' && tasks.value.length > 1) {
      pick.value = tasks.value[(tasks.value.indexOf(next.value)+1)%tasks.value.length].id
    }
    return
  }
  sending.value = true
  feedbackError.value = ''
  try {
    await personal.feedback(level,next.value.id,action)
    emit('updated',action === 'dislike' ? '已记录偏好。' : '已调整推荐。')
  } catch {
    feedbackError.value = '暂时无法更新建议。可以直接选择备选练习。'
  } finally {
    sending.value = false
  }
}

const generated = ref<Plan>()
const generating = ref(false)
const planError = ref(false)
let controller: AbortController | undefined
watch(() => props.data, (_value,_old,cleanup) => {
  generated.value = undefined
  planError.value = false
  generating.value = false
  cleanup(() => controller?.abort())
}, {immediate:true})

async function generatePlan() {
  if (generating.value) return
  generating.value = true
  planError.value = false
  const current = controller = new AbortController()
  try {
    const plan = await personal.plan(level, { ...props.options, minutes:props.data.minutes }, current.signal)
    if (!current.signal.aborted) generated.value = plan
  } catch {
    if (!current.signal.aborted) planError.value = true
  } finally {
    if (!current.signal.aborted) generating.value = false
  }
}
</script>

<template>
  <div class="lr-grid">
    <div class="lr-stack">
      <section ref="focus" class="lr-panel lr-focus" tabindex="-1">
        <template v-if="next">
          <header class="lr-row">
            <span class="lr-eyebrow">{{ taskTypes[next.kind] }}　/　{{ modules[next.module] || '学习任务' }}</span>
            <span class="lr-num">约 {{ next.minutes }} 分钟</span>
          </header>
          <svg viewBox="0 0 155 137" class="lr-art" fill="none" stroke="currentColor" aria-hidden="true">
            <circle cx="85" cy="69" r="52" stroke-dasharray="2 5"/><circle cx="85" cy="69" r="38" opacity=".5"/>
            <path d="M2 69h152M85 3v128" stroke-dasharray="6 5"/>
            <path v-for="(strand, index) in ribbon" :key="index" stroke-width=".8" :d="strand.path">
              <animate v-if="strand.values" attributeName="d" :values="strand.values" dur="5.8s" repeatCount="indefinite" />
            </path>
            <path stroke="var(--rl-orange)" stroke-width="2" d="M82 69h6M85 66v6M85 11v11"/>
          </svg>
          <h2>{{ next.title }}</h2>
          <p class="lr-instruction">{{ next.detail }}</p>
          <div class="lr-reason">
            <strong>为什么推荐</strong>
            <p>{{ next.reason }}</p>
          </div>
          <div class="lr-actions">
            <button class="lr-main" :disabled="disabled" @click="launch">{{ pending ? '正在打开…' : next.kind === 'resume' ? '继续练习　→' : '开始练习　→' }}</button>
            <button v-if="tracking || alternatives.length" :disabled="disabled" @click="feedback('skip')">{{ tracking ? '换一个' : '临时换一个' }}</button>
            <button :aria-expanded="explanation" @click="explanation=!explanation">{{ explanation ? '收起依据 ↑' : '查看依据 ↓' }}</button>
          </div>
          <p v-if="launchError || feedbackError" role="alert">{{ launchError || feedbackError }}</p>
          <div v-if="explanation" class="lr-divider">
            <p>今天可用 {{ data.minutes }} 分钟。{{ !options.audio ? '已排除需要听音或录音的任务。' : !options.mic ? '已排除需要录音的任务。' : '允许听音和录音练习。' }}</p>
            <FactRows v-if="records.length" :rows="records" />
            <button @click="emit('profile', data.metrics.find(m=>m.id===next?.skill || m.module===next?.module)?.id)">查看分项明细 →</button>
          </div>
          <div class="lr-divider lr-check-effect">
            <b>如何检查效果</b> {{ next.check }}
            <div v-if="tracking" class="lr-actions">
              <button :disabled="disabled" @click="feedback('not_now')">今天不方便</button>
              <button :disabled="disabled" @click="feedback('dislike')">不适合我</button>
            </div>
            <p v-else class="lr-note">轨迹记录已暂停，练习偏好不会保存。<button @click="emit('settings')">管理设置 →</button></p>
          </div>
        </template>
        <template v-else>
          <span class="lr-eyebrow">今日建议</span>
          <h2>暂无合适任务</h2>
          <p>可以调整可用时间或设备条件，也可以从导航栏自由选择练习。</p>
          <button @click="emit('settings')">查看目标与偏好</button>
        </template>
      </section>
      <section v-if="data.minutes > 5 && alternatives.length" class="lr-panel">
        <div class="lr-row"><h3>备选练习</h3></div>
        <article v-for="alt in alternatives" :key="alt.id" class="lr-entry lr-row">
          <div class="lr-slot"><strong>{{ alt.title }}</strong><p>{{ alt.minutes }} 分钟 · {{ alt.reason }}</p></div>
          <button :disabled="disabled" @click="pick=alt.id; focus?.focus()">改练这项</button>
        </article>
      </section>
      <slot />
      <section v-if="data.followups.length" class="lr-panel">
        <div class="lr-row"><h3>复测与效果</h3><span class="lr-note">{{ data.summary.retests_due }} 项到期</span></div>
        <article class="lr-entry" v-for="entry in followups" :key="entry.id">
          <div class="lr-row"><strong>{{ entry.title }}</strong><span class="lr-status">{{ followupLabels[entry.status] }}</span></div>
          <p>{{ entry.due_on }} · {{ entry.detail }}</p>
          <p v-if="entry.result" class="lr-next">{{ entry.result }}</p>
        </article>
        <button v-if="data.followups.length>4" class="lr-wide" @click="showAll=!showAll">{{ showAll ? '收起记录' : '查看全部复测 · ' + data.followups.length }}</button>
      </section>
      <section class="lr-panel">
        <div class="lr-row"><h3>本次学习计划</h3><span class="lr-note">{{ generated?.used_ai ? 'AI 计划' : '规则计划' }} · {{ data.minutes }} 分钟</span></div>
        <p v-if="generated" class="lr-plan">{{ generated.text }}</p>
        <ol v-else><li v-for="(line,index) in data.plan" :key="index">{{ line }}</li></ol>
        <template v-if="data.settings.settings.ai_memory && data.settings.settings.personalized">
          <p v-if="planError || generated && !generated.used_ai" class="lr-note">AI 暂不可用，保留规则计划。</p>
          <button :disabled="generating || disabled" @click="generatePlan">{{ generating ? '正在生成…' : '生成 AI 个性计划' }}</button>
        </template>
        <button v-else @click="emit('settings')">管理 AI 学习摘要授权 →</button>
      </section>
    </div>
    <div class="lr-stack">
      <section class="lr-panel">
        <div class="lr-row"><h3>能力证据</h3><span class="lr-note">近 {{ data.days }} 天</span></div>
        <button v-for="m in highlights" :key="m.id" class="lr-metric" @click="emit('profile',m.id)">
          <span class="lr-row"><strong>{{ m.label }}</strong><b class="lr-num">{{ m.value }}</b></span>
          <span v-if="m.rate!=null" class="lr-meter"><i :style="{width: Math.min(100, Math.max(0, m.rate*100)) + '%'}" /></span>
          <span class="lr-row">
            <span class="lr-note">{{ m.scope }}</span>
            <span class="lr-action">
              {{ m.status === 'unknown' ? '查看条件' : statuses[m.status] }}
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          </span>
        </button>
        <button class="lr-wide" @click="emit('profile')">查看能力画像　→</button>
      </section>
      <section class="lr-panel">
        <div class="lr-row"><h3>学习轨迹</h3><span class="lr-note">近 7 个学习日</span></div>
        <p>学习 {{ data.summary.active_days }} 天 · {{ data.summary.practice_count }} 次练习<span v-if="data.summary.active_minutes != null"> · 已知用时{{ data.summary.active_minutes === 0 ? '不足 1' : ' ' + data.summary.active_minutes }} 分钟</span></p>
        <FactRows :rows="data.recent.slice(0,2)" />
        <button class="lr-wide" @click="emit('history')">查看完整轨迹　→</button>
      </section>
    </div>
  </div>
</template>
