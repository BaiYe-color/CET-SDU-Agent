import { computed, reactive } from 'vue'
import { request, setTeaching as saveMethod, type Skill, type SkillMarket } from '@/views/skillMarketData'

export const teaching = reactive({
  methods: [] as Skill[],
  activeId: null as string | null,
  activeByCategory: null as Record<string,string> | null,
  failed: false,
  busy: false,
})
function selected(category: string) {
  const id = teaching.activeByCategory?.[category]
  return id ? teaching.methods.find(item => item.id === id && item.category === category) : undefined
}
export const globalStyle = computed(() => teaching.activeByCategory
  ? selected('综合') : teaching.methods.find(item => item.id === teaching.activeId))
export const activeMethod = globalStyle
export function methodFor(category: string) {
  return selected(category) ?? globalStyle.value
}
let loading: Promise<void> | undefined
let revision = 0

export function applyTeachingCatalog(data: SkillMarket) {
  revision++
  loading = undefined
  teaching.methods = data.skills.filter(item => item.installed).map(item =>
    data.profiles?.[item.id] ? { ...item, profile: data.profiles[item.id] } : item)
  teaching.activeByCategory = data.active_by_category ?? null
  teaching.activeId = data.active_id ?? null
  teaching.failed = false
}

export function refreshTeaching() {
  if (loading) return loading
  const seq = ++revision
  loading = request<SkillMarket>().then(data => {
    if (seq !== revision) return
    applyTeachingCatalog(data)
  }).catch(() => {
    if (seq !== revision) return
    teaching.activeId = null
    teaching.activeByCategory = null
    teaching.methods = []
    teaching.failed = true
  }).finally(() => {
    if (seq === revision) loading = undefined
  })
  return loading
}

export function syncTeaching() {
  loading = undefined
  void refreshTeaching()
}

export async function setTeaching(id: string | null, category?: string) {
  if (teaching.busy) return
  teaching.busy = true
  try {
    const result = await saveMethod(id, category)
    revision++
    loading = undefined
    teaching.activeId = result.active_id
    teaching.activeByCategory = result.active_by_category ?? null
    teaching.failed = false
    window.dispatchEvent(new Event('cet-teaching-changed'))
  } catch {
    teaching.failed = true
  } finally {
    teaching.busy = false
  }
}
