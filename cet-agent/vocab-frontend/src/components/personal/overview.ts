import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { personal, type Fact, type Level, type Metric, type Overview, type SessionOptions, type Task } from '@/api/personal'
import { startLearningTask } from '@/utils/learningTrail'

export const modules: Record<string, string> = {
  vocab:'词汇复习', typing:'打字', dictation:'默写', wordbook:'背单词', assessment:'词汇量快测',
  phrases:'短语句式', cloze:'句子填空', reading:'阅读题库', coach:'阅读指导', synonyms:'同义星系',
  listening:'听力', writing:'作文', rewrite:'句子升级', blocks:'模板练习', upgrade:'语料升级',
  translation:'翻译', speaking:'口语', shadowing:'影视跟读', pronunciation:'发音训练',
  exam:'限时模考', games:'游戏', chat:'备考对话', skills:'方法带练'
}
export const kinds: Record<Fact['kind'], string> = {
  first:'独立首答', assisted:'辅助练习', repeat:'重复练习', unknown:'条件未知',
  activity:'参与记录', training:'专项训练', retest:'复测', assessment:'测评'
}
export const statuses: Record<Metric['status'], string> = {
  unknown:'待了解', limited:'证据有限', observed:'已观察', practice:'仅计训练'
}
// Preserve the original order within each group and keep unmeasured skills accessible.
export function orderedMetrics(metrics: Metric[]) {
  const rank = { observed:0, limited:1, practice:2, unknown:3 }
  return [...metrics].sort((a,b) => rank[a.status] - rank[b.status])
}
export const taskTypes: Record<Task['kind'], string> = {
  resume:'接着练', review:'到期复习', retest:'复测', train:'针对训练', baseline:'了解起点', explore:'尝试新练习'
}
export const levelName = (level: Level) => level === 'cet6' ? 'CET-6' : 'CET-4'

// The backend groups records at 04:00 in Asia/Shanghai (UTC+8).
export function studyDay(at: string | number): string {
  const date = new Date(at).valueOf()
  return Number.isFinite(date) ? new Date(date + 4 * 3600_000).toISOString().slice(0,10) : ''
}
export function clock(at: string): string {
  const date = Date.parse(at)
  return Number.isFinite(date) ? new Date(date + 8 * 3600_000).toISOString().slice(11,16) : ''
}

export function constraints(level: Level): SessionOptions {
  const defaults = { audio: true, mic: true }
  try {
    const saved = JSON.parse(sessionStorage.getItem('cet-session-constraints-' + level) || 'null')
    if (!saved || saved.day !== studyDay(Date.now())) return defaults
    const minutes = Number.isInteger(saved.minutes) && saved.minutes >= 5 && saved.minutes <= 240 ? saved.minutes : undefined
    return { minutes, audio: saved.audio !== false, mic: saved.audio !== false && saved.mic !== false }
  } catch { return defaults }
}

export function useOverview(level: Level) {
  const data = shallowRef<Overview>()
  const options = ref(constraints(level))
  const days = ref(30)
  const busy = ref(false)
  const error = ref('')
  const refreshKey = ref(0)
  function reload() { refreshKey.value++ }
  function change(next: SessionOptions) {
    options.value = next
    try {
      sessionStorage.setItem('cet-session-constraints-' + level, JSON.stringify({ ...next, day: studyDay(Date.now()) }))
    } catch { /* Session-only preferences are optional. */ }
  }
  watch([days, options, refreshKey], async (_, __, cleanup) => {
    const handle = new AbortController()
    cleanup(() => handle.abort())
    busy.value = true
    error.value = ''
    try {
      const result = await personal.overview(level, days.value, options.value, handle.signal)
      if (handle.signal.aborted) return
      data.value = result
    } catch {
      if (!handle.signal.aborted) {
        data.value = undefined
        error.value = '暂时无法加载学习建议与画像。可稍后重试，或先查看下方的专项记录。'
      }
    } finally {
      if (!handle.signal.aborted) busy.value = false
    }
  }, { immediate: true })
  return { data, options, days, busy, error, change, reload, refreshKey }
}

// Launch only by explicit user action. Merely opening a route is not starting a task.
export function useTask(level: Level, selected: () => Task | undefined | null, tracking: () => boolean) {
  const router = useRouter()
  const pending = ref(false)
  const error = ref('')
  const current = computed(selected)
  let active = true
  onScopeDispose(() => { active = false })
  watch(() => current.value?.id, (id) => {
    error.value = ''
    if (id && tracking()) void personal.feedback(level, id, 'seen').catch(() => {})
  }, { immediate:true })
  async function launch() {
    const task = current.value
    if (!task || pending.value) return
    pending.value = true
    error.value = ''
    try {
      await startLearningTask(task, level, router)
    } catch {
      if (active) error.value = '没有启动任务。请刷新建议，或换一项练习。'
    } finally {
      if (active) pending.value = false
    }
  }
  return { pending, launch, launchError: error }
}
