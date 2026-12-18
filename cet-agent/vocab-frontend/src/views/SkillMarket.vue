<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import TopNav from '@/components/TopNav.vue'
import Icon from './SkillGlyph.vue'
import { applyTeachingCatalog } from '@/composables/teaching'
import {
  categories, download, methodDestination, parseMethod, request, setTeaching,
  type Category, type Course, type Job, type Method, type Skill, type SkillMarket,
} from './skillMarketData'

const router = useRouter()
const skills = ref<Skill[]>([])
const jobs = ref<Job[]>([])
const installed = computed(() => skills.value.filter(s => s.installed))
const activeByCategory = ref<Record<string, string>>({})
const isActive = (s: Skill) => s.installed && activeByCategory.value[s.category] === s.id
const enabled = computed(() => installed.value.filter(isActive))
const categoryName = (category: Category) => category === '综合' ? '讲解风格' : category
const installedGroups = computed(() => categories.map(category => ({
  category,
  methods: installed.value.filter(s => s.category === category),
})).filter(group => group.methods.length))
const loading = ref(true)
const loadError = ref('')
const error = ref('')
const busy = ref('')
const message = ref('')
const tabs = ['全部', 'B 站精选', 'Top 10', '已安装', '我的'] as const
const tab = ref<typeof tabs[number]>('全部')
const filter = ref('')
const query = ref('')
const lessons = computed(() => skills.value.filter(s => s.course))
const creators = computed(() => [...new Set(lessons.value.map(s => s.course!.teacher))])
const ranking = computed(() => {
  const sorted = [...lessons.value].sort((a,b) => b.course!.views - a.course!.views)
  return sorted.filter((s,i) => sorted.findIndex(t=>t.course!.teacher === s.course!.teacher)===i).slice(0,10)
})
const groups = computed(() => ({
  '全部': [...lessons.value, ...skills.value.filter(s=>!s.course)],
  'B 站精选': lessons.value, 'Top 10': ranking.value, '我的': skills.value.filter(s=>s.mine), '已安装': installed.value,
}))
const scoped = computed(() => groups.value[tab.value])
const teacher = ref('')
function destinationName(s: Skill) {
  const name = router.resolve(methodDestination(s)).name
  return typeof name === 'string' ? name : categoryName(s.category)
}
function actionLabel(s: Skill) {
  if (busy.value === 'apply:' + s.id) return isActive(s) ? '正在进入…' : '正在启用…'
  if (isActive(s)) return '进入' + destinationName(s)
  return s.installed ? '启用并进入' + destinationName(s) : '安装并启用'
}
function preview(s: Skill) {
  if (s.profile?.when && s.profile.when !== s.summary) return { label: '适用', text: s.profile.when }
  if (s.profile?.checks?.[0]) return { label: '判断', text: s.profile.checks[0] }
}
function matches(s: Skill, q: string) {
  if (!q) return true
  const profile = s.profile
  const example = profile?.example
  return [
    s.title, s.summary, s.author, s.source, s.category, categoryName(s.category),
    s.course?.teacher, s.course?.account, s.course?.video, s.course?.part, s.course?.basis,
    profile?.principle, profile?.when, profile?.pitfall, profile?.before, profile?.after,
    ...(profile?.checks || []), example?.source, example?.contrast, example?.revision, example?.why,
  ].some(text => text && normalize(text).includes(q))
}
function normalize(s: string) {
  return s.toLowerCase().replace(/\s+/g,'').replace('刘晓燕','刘晓艳')
    .replace(/教过(?:外国人?|老外)的英语老师/g,'教过老外的英文老师')
}
const visible = computed(() => {
  const q = normalize(query.value)
  return scoped.value.filter(s => (!teacher.value || s.course?.teacher===teacher.value) &&
    (!filter.value || s.category === filter.value) &&
    matches(s, q)).map(s => ({ s, hint: preview(s) }))
})
function reset(value: typeof tabs[number] = '全部') {
  tab.value = value
  teacher.value = filter.value = query.value = ''
}

const course = reactive<Course>({ url: '', title: '', category: '综合', notes: '' })
const expanded = ref(false)
const notes = ref<HTMLTextAreaElement>()
const drafts = new Map<string, Course>()
const focusJob = ref('')
const jobText = { queued: '排队中', running: '提取中', done: '已完成', failed: '提取失败' }
const pending = (job: Job) => job.status === 'queued' || job.status === 'running'
const activeJobs = computed(() => jobs.value.filter(pending))
const recent = computed(() => jobs.value.find(j => j.id === focusJob.value) || activeJobs.value[0])
const modal = ref<HTMLDialogElement>()
const mode = ref<'detail' | 'history' | 'import' | 'publish' | 'remove'>('detail')
const selectedId = ref('')
const selected = computed(() => skills.value.find(s => s.id === selectedId.value))
const author = ref('')
const rights = ref(false)
const imported = ref<Method>()
const visibility = { builtin: '内置', private: '私有', public: '公开' }
const nameOf = (s: Skill) => s.author || (s.visibility === 'builtin' ? 'CET Agent' : s.mine ? '我' : '社区作者')
const titles = { detail: '方法详情', history: '提取记录', import: '导入方法', publish: '发布设置', remove: '删除方法' }
let refreshTimer = 0
let noticeTimer = 0
let revision = 0
let disposed = false

function notify(text: string) {
  message.value = text
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => { message.value = '' }, 3200)
}
function reason(e: unknown) {
  if (e instanceof TypeError || e instanceof DOMException) return '网络连接异常，请稍后重试。'
  return e instanceof Error ? e.message : '操作失败，请重试。'
}
async function refresh() {
  const current = ++revision
  clearTimeout(refreshTimer)
  try {
    const list = await request<SkillMarket>()
    if (disposed || current !== revision) return
    if (!Array.isArray(list?.skills) || !Array.isArray(list?.jobs)) throw new Error('暂时无法读取方法列表。')
    applyTeachingCatalog(list)
    skills.value = list.skills
    const legacy = !list.active_by_category && installed.value.find(s => s.id === list.active_id)
    activeByCategory.value = list.active_by_category ?? (legacy ? { [legacy.category]: legacy.id } : {})
    jobs.value = list.jobs
    if (loading.value && !activeJobs.value.length && jobs.value[0]?.status === 'failed') focusJob.value = jobs.value[0].id
    for (const job of list.jobs) if (job.status === 'done') drafts.delete(job.id)
    loadError.value = ''
  } catch (e) {
    if (current === revision) {
      loadError.value = reason(e)
    }
  } finally {
    if (current === revision && !disposed) {
      loading.value = false
      if (activeJobs.value.length || loadError.value) refreshTimer = window.setTimeout(refresh, loadError.value ? 6000 : 1800)
    }
  }
}
function syncTeaching() {
  if (!busy.value && !loading.value) void refresh()
}
onMounted(() => {
  window.addEventListener('focus', syncTeaching)
  window.addEventListener('cet-teaching-changed', syncTeaching)
  void refresh()
})
onUnmounted(() => {
  window.removeEventListener('focus', syncTeaching)
  window.removeEventListener('cet-teaching-changed', syncTeaching)
  disposed = true
  revision++
  clearTimeout(refreshTimer)
  clearTimeout(noticeTimer)
  drafts.clear()
})
async function act(key: string, work: () => Promise<void>) {
  if (busy.value) return
  busy.value = key
  error.value = message.value = ''
  try {
    await work()
  } catch (e) {
    error.value = reason(e)
  } finally {
    busy.value = ''
  }
}
function show(view: typeof mode.value, id = '') {
  error.value = message.value = ''
  if (id) selectedId.value = id
  if (view === 'publish') {
    author.value = selected.value?.author || ''
    rights.value = false
  }
  if (view === 'import') imported.value = undefined
  mode.value = view
  if (!modal.value?.open) modal.value?.showModal()
  if (modal.value) modal.value.scrollTop = 0
}
function close() {
  modal.value?.close()
  error.value = ''
}
function retry(job: Job) {
  close()
  const draft = drafts.get(job.id)
  if (draft) Object.assign(course, draft)
  expanded.value = true
  nextTick(() => {
    notes.value?.focus()
    notes.value?.scrollIntoView({ block: 'center' })
  })
}
function extract() {
  const data: Course = { title: course.title.trim(), url: course.url.trim(), notes: course.notes.trim(), category: course.category }
  if (!data.url && !data.notes) {
    error.value = '请填写 B 站课程链接、BV 号，或粘贴笔记 / 字幕。'
    expanded.value = true
    return
  }
  act('extract', async () => {
    const job = await request<Job>('/extract', data)
    if (!job?.id) throw new Error('未收到任务编号，请先查看提取记录。')
    focusJob.value = job.id
    drafts.set(job.id, data)
    jobs.value = [job, ...jobs.value.filter(j => j.id !== job.id)]
    Object.assign(course, { url: '', title: '', notes: '', category: '综合' })
    expanded.value = false
    await refresh()
  })
}
async function refreshTeaching() {
  await refresh()
  window.dispatchEvent(new Event('cet-teaching-changed'))
}
async function changeTeaching(id: string | null, category?: Category) {
  try {
    await setTeaching(id, category)
  } finally {
    await refreshTeaching()
  }
  if (disposed) return
  if (loadError.value) throw new Error('未能确认启用状态，请重新加载方法列表。')
  const current = category ? activeByCategory.value[category] ?? null : null
  if (category ? current !== id : enabled.value.length > 0) {
    throw new Error('启用状态已变化，请核对当前方法后重试。')
  }
}
function applyMethod(s: Skill, enter = true) {
  if (loadError.value) return
  const fromDetail = modal.value?.open && mode.value === 'detail'
  act('apply:' + s.id, async () => {
    if (!s.installed) {
      await request('/' + encodeURIComponent(s.id) + '/install', { installed: true })
    }
    if (!isActive(s)) {
      try {
        await changeTeaching(s.id, s.category)
      } catch (e) {
        if (!s.installed && installed.value.some(item => item.id === s.id)) {
          throw new Error('方法已安装，暂未确认启用。' + reason(e))
        }
        throw e
      }
    }
    if (disposed) return
    const confirmed = enabled.value.find(item => item.id === s.id)
    if (!confirmed) throw new Error('方法未启用，请刷新后重试。')
    const stillOpen = modal.value?.open && mode.value === 'detail' && selectedId.value === s.id
    if (enter && (fromDetail ? stillOpen : !modal.value?.open)) {
      await router.push(methodDestination(confirmed))
    } else {
      notify('已启用「' + confirmed.title + '」')
    }
  })
}
function restore(category?: Category) {
  if (loadError.value) return
  act('restore', async () => {
    await changeTeaching(null, category)
    notify(category ? '已停用' + categoryName(category) : '已全部恢复默认')
  })
}
function switchTeaching(event: Event) {
  const input = event.target as HTMLSelectElement
  const method = installed.value.find(s => s.id === input.value)
  input.value = ''
  if (method && !isActive(method)) applyMethod(method, false)
}
function change(s: Skill, action: 'uninstall' | 'publish' | 'remove') {
  if (action !== 'uninstall' && !s.mine) return
  const publishing = s.visibility !== 'public'
  if (action === 'publish' && publishing && (!author.value.trim() || !rights.value)) return
  act(s.id, async () => {
    const path = '/' + encodeURIComponent(s.id)
    if (action === 'uninstall') {
      await request(path + '/install', { installed: false })
      notify('已卸载「' + s.title + '」')
    } else if (action === 'publish') {
      await request(path + '/publish', { public: publishing, author: publishing ? author.value.trim() : s.author })
      show('detail')
      notify(publishing ? '已发布到方法市场' : '已转为私有')
    } else {
      await request(path, undefined, true)
      close()
      notify('方法已删除')
    }
    await refreshTeaching()
  })
}
async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  imported.value = undefined
  await act('file', async () => {
    if (file.size > 1024 * 1024) throw new Error('请选择小于 1 MB 的方法 JSON 文件。')
    imported.value = parseMethod(await file.text())
  })
}
function saveImport() {
  if (!imported.value) return
  act('import', async () => {
    const item = await request<Skill>('/import', imported.value)
    reset('我的')
    await refresh()
    show('detail', item.id)
    notify('已导入「我的」')
  })
}
</script>

<template>
  <div class="skill-market">
    <TopNav active="skills" />
    <main class="market-page">
      <header class="market-head">
        <div class="brand-line"><h1>方法市场</h1></div>
        <div class="actions">
          <button class="ghost" @click="show('history')"><Icon name="history" />提取记录<b v-if="activeJobs.length">{{ activeJobs.length }}</b></button>
          <button class="outline" @click="show('import')"><Icon name="upload" />导入 JSON</button>
        </div>
      </header>

      <section class="teaching-bar" :class="{ enabled: enabled.length }" aria-labelledby="teaching-label">
        <div class="teaching-icon"><Icon name="teaching"/></div>
        <div class="teaching-current">
          <h2 id="teaching-label">当前方法</h2>
          <p role="status" v-if="loading || loadError">{{ loading ? '正在加载…' : '暂时无法同步启用状态' }}</p>
          <p v-else-if="!enabled.length">默认讲解</p>
        </div>
        <div class="teaching-controls">
          <label class="switcher" :class="{ unavailable: !installed.length || loading || loadError }">
            <Icon name="switch"/>
            {{ installed.length ? '切换已安装方法' : '暂无已安装方法' }}
            <select aria-label="切换已安装方法" :disabled="!!busy || loading || !!loadError || !installed.length" @change="switchTeaching">
              <option value="" disabled selected>选择已安装方法</option>
              <optgroup v-for="group in installedGroups" :key="group.category" :label="categoryName(group.category)">
                <option v-for="s in group.methods" :key="s.id" :value="s.id" :disabled="isActive(s)">{{ s.title }} · {{ nameOf(s) }}{{ isActive(s) ? ' · 已启用' : '' }}</option>
              </optgroup>
            </select>
          </label>
          <button class="reset-teaching" :disabled="!enabled.length || !!busy || !!loadError" @click="restore()"><Icon name="restore"/>全部恢复默认</button>
        </div>
        <ul v-if="enabled.length" class="enabled-methods" aria-label="已启用的方法">
          <li v-for="s in enabled" :key="s.id">
            <strong>{{ categoryName(s.category) }}</strong>
            <button class="enabled-title" :title="s.title" @click="show('detail',s.id)">{{ s.title }}</button>
            <button class="disable" :aria-label="'停用' + s.title" :disabled="!!busy || !!loadError" @click="restore(s.category)">停用</button>
          </li>
        </ul>
      </section>

      <form class="studio" @submit.prevent="extract">
        <svg class="studio-art" aria-hidden="true" viewBox="0 0 320 180" fill="none">
          <defs>
            <linearGradient id="market-face" x2=".85" y2="1">
              <stop stop-color="#83beff"/><stop offset="1" stop-color="#2e63d8"/>
            </linearGradient>
            <linearGradient id="market-side">
              <stop stop-color="#608af5"/><stop offset=".54" stop-color="#2853bd"/><stop offset="1" stop-color="#507fe5"/>
            </linearGradient>
          </defs>
          <g stroke="#5c8fe2" stroke-opacity=".35" stroke-dasharray="4 5">
            <path d="M0 99 185 10l157 76M32 167 320 29M95 179 320 71M82 13l238 119M0 24l305 156M5 75l205 106"/>
          </g>
          <path fill="#3266ce" opacity=".15" d="m77 128 98-44 101 46-93 45Z"/>
          <g v-for="(y,i) in [48,24,0]" :key="y" :transform="'translate(0 '+y+')'">
            <path d="M91 62v10q0 4 6 7l72 35q9 4 18 0l73-35q6-3 6-7V62" :fill="i===2?'url(#market-side)':i?'#80a6ef':'#aac6f6'"/>
            <path d="m97 56 72-35q9-4 18 0l73 35q12 6 0 12l-73 35q-9 4-18 0L97 68q-12-6 0-12Z" :fill="i===2?'url(#market-face)':'#e8f4ff'" stroke="#fff" stroke-width="1.5"/>
          </g>
          <path d="m131 63 17-8q-17-9-4-15 11-5 25 5l17-8 17 9q-18 9-2 15 9 4 22-5l14 7-20 10q-10-8-21-3-12 6 3 12l-15 7-19-9q15-8 2-14-8-4-20 5Z" fill="#fff"/>
          <path d="M68 39q1 14 14 15-13 1-14 15-1-14-14-15 13-1 14-15ZM264 111q2 16 17 17-15 2-17 17-2-15-17-17 15-1 17-17Z" fill="#ffbb47"/>
          <path d="m260 18 15 7v16l-15 7-15-7V25Z" fill="#749ff1"/><path d="m260 18 15 7-15 8-15-8Z" fill="#cdeaff"/>
        </svg>
        <div class="studio-body">
          <h2>提取方法</h2>
          <div class="source-row">
            <label class="entry"><Icon name="link"/><input v-model="course.url" maxlength="2048" :disabled="busy==='extract'" aria-label="B 站链接或 BV 号" placeholder="B 站视频链接或 BV 号" /></label>
            <button class="primary" :disabled="!!busy"><Icon name="spark"/>{{ busy==='extract'?'提交中':'提取' }}</button>
          </div>
          <button type="button" class="extras" :aria-expanded="expanded" @click="expanded=!expanded">
            <Icon name="notes"/>{{ expanded ? '收起设置' : course.notes.trim() ? '已添加笔记 / 字幕' : '笔记 / 字幕与设置' }}
            <Icon name="back"/>
          </button>
        </div>
        <fieldset v-if="expanded" :disabled="busy==='extract'" class="extra-fields">
          <label>方法名称（选填）<input v-model="course.title" maxlength="60" /></label>
          <label>分类<select v-model="course.category"><option v-for="c in categories" :key="c" :value="c">{{ categoryName(c) }}</option></select></label>
          <label>课程笔记或字幕<textarea ref="notes" v-model="course.notes" maxlength="30000" rows="5" placeholder="请勿粘贴个人隐私信息。" /></label>
          <button class="primary" :disabled="!!busy">{{ busy==='extract'?'提交中':'开始提取' }}</button>
        </fieldset>
      </form>

      <div v-if="recent" class="activity" role="status">
        <i v-if="pending(recent)" class="spinner"/>
        <strong>{{ jobText[recent.status] }}</strong>
        <span>{{ recent.message }}</span>
        <button v-if="recent.status==='failed'" class="soft" @click="retry(recent)">补充笔记重试</button>
        <button v-else-if="recent.skill_id && skills.some(s=>s.id===recent?.skill_id)" class="soft" @click="show('detail',recent.skill_id)">查看方法</button>
        <button v-else-if="pending(recent)" class="ghost" @click="show('history')">查看提取记录</button>
        <button v-if="!pending(recent)" aria-label="收起提取结果" @click="focusJob=''"><Icon name="close"/></button>
      </div>
      <div v-if="loadError" class="activity warning" role="alert"><span>{{ loadError }}</span><button @click="refresh">重新加载</button></div>
      <section class="toolbar" aria-label="查找方法">
        <div class="tabs">
          <button v-for="item in tabs" :key="item" :aria-pressed="tab===item" @click="reset(item)">{{ item }}<small v-if="item!=='Top 10'">{{ groups[item].length }}</small></button>
        </div>
        <label class="entry"><Icon name="search"/><input v-model="query" type="search" placeholder="搜老师、课程、方法或 BV 号" aria-label="搜索方法、作者、判别要点或纠错示例"/></label>
      </section>
      <div v-if="tab==='Top 10' && ranking.length" class="rank-note">
        {{ ranking[0].course!.date }} · 收录 {{ creators.length }} 位 UP 主 · 各取播放量最高的课程排名
      </div>
      <div class="categories" role="group" aria-label="按分类筛选">
        <button v-for="c in ['',...categories]" :key="c" :aria-pressed="filter===c" @click="filter=c">{{ c === '综合' ? '讲解风格' : c || '全部分类' }}</button>
        <select v-if="tab!=='Top 10' && scoped.some(s=>s.course)" class="teachers" aria-label="选择授课老师" v-model="teacher">
          <option value="">全部老师</option>
          <option v-for="name in creators.filter(n=>scoped.some(s=>s.course?.teacher===n))" :key="name">{{ name }}</option>
        </select>
      </div>
      <div v-if="loading" class="empty" role="status"><i class="spinner"/>正在加载方法…</div>
      <div v-else-if="visible.length" class="market-grid">
        <article v-for="{ s, hint } in visible" :key="s.id" class="plugin" :class="{'course-card':s.course}">
          <div v-if="s.course" class="course-label">
            <strong v-if="tab==='Top 10'">{{ String(ranking.indexOf(s)+1).padStart(2,'0') }}</strong>
            <span>{{ s.course.teacher }}</span>
            <small v-if="tab==='Top 10'">{{ s.course.views.toLocaleString('zh-CN') }} 播放</small>
          </div>
          <div class="identity">
            <Icon :name="s.id.startsWith('style-') ? s.id : s.category"/>
            <div>
              <h2><button class="open" @click="show('detail',s.id)">{{ s.title }}</button></h2>
              <div class="byline">
                <span>{{ categoryName(s.category) }}</span><span>{{ nameOf(s) }}</span>
                <small v-if="isActive(s)" class="live-tag"><Icon name="check"/>已启用</small>
                <small v-else>{{ s.installed ? '已安装' : visibility[s.visibility] }}</small>
              </div>
            </div>
          </div>
          <p>{{ s.summary }}</p>
          <div v-if="hint" class="method-preview">
            <strong>{{ hint.label }}</strong><span>{{ hint.text }}</span>
          </div>
          <footer>
            <button class="outline" :aria-label="'查看方法详情 · ' + s.title" @click="show('detail',s.id)">方法详情</button>
            <button class="market-apply" :disabled="!!busy || !!loadError" @click="applyMethod(s)">{{ actionLabel(s) }}<Icon name="arrow"/></button>
          </footer>
        </article>
      </div>
      <div v-else-if="!loadError" class="empty">
        <Icon name="search"/>
        <h2>{{ query || filter || teacher ? '没有匹配的方法' : tab==='已安装'?'还没有安装方法':tab==='我的'?'还没有自己的方法':'暂时没有方法' }}</h2>
        <button v-if="query || filter || teacher" class="soft" @click="reset(tab)">清除搜索和分类</button>
        <button v-else-if="tab==='已安装'" class="soft" @click="reset()">浏览全部方法</button>
        <button v-else class="soft" @click="show('import')">导入方法</button>
      </div>
      <div v-if="!modal?.open && (error || message)" class="toast" :role="error?'alert':'status'">
        {{ error || message }}<button aria-label="关闭提示" @click="error=message=''"><Icon name="close"/></button>
      </div>
    </main>

    <dialog ref="modal" aria-labelledby="market-dialog" :class="{wide:mode==='detail'}" @close="selectedId=''" @cancel="error=''" @click.self="close">
      <div class="dialog-inner">
        <header>
          <button v-if="mode==='publish'||mode==='remove'" aria-label="返回详情" @click="show('detail')"><Icon name="back"/></button>
          <h2 id="market-dialog">{{ titles[mode] }}</h2>
          <button aria-label="关闭" @click="close"><Icon name="close"/></button>
          <p v-if="error || loadError" class="warning" role="alert">{{ error || loadError }}</p>
          <p v-else-if="message" role="status">{{ message }}</p>
        </header>
        <template v-if="mode==='history'">
          <p v-if="!jobs.length">暂无提取记录。</p>
          <div v-for="job in jobs" :key="job.id" class="job">
            <strong><i v-if="pending(job)" class="spinner"/>{{ jobText[job.status] }} · {{ skills.find(s=>s.id===job.skill_id)?.title || drafts.get(job.id)?.title || job.id.slice(-8) }}</strong>
            <p>{{ job.message }}</p>
            <button v-if="job.status==='failed'" class="soft" @click="retry(job)">粘贴笔记或字幕重试</button>
            <button v-else-if="job.skill_id && skills.some(s=>s.id===job.skill_id)" class="soft" @click="show('detail',job.skill_id)">查看方法</button>
          </div>
        </template>
        <template v-else-if="mode==='import'">
          <label class="file">选择 JSON 文件<input type="file" accept=".json,application/json" :disabled="!!busy" @change="readFile"/></label>
          <template v-if="imported">
            <h3>{{ imported.title }} · {{ categoryName(imported.category) }}</h3>
            <p>{{ [imported.author, imported.version, imported.source].filter(Boolean).join(' · ') }}</p>
            <p>{{ imported.summary }}</p>
            <p class="origin">私有 · 仅自己可见</p>
            <button class="primary" :disabled="!!busy" @click="saveImport">确认导入</button>
          </template>
        </template>
        <template v-else-if="selected">
          <div class="identity">
            <Icon :name="selected.id.startsWith('style-') ? selected.id : selected.category"/>
            <div><h3>{{ selected.title }}</h3><p>{{ categoryName(selected.category) }} · {{ nameOf(selected) }} · {{ selected.version }} · {{ visibility[selected.visibility] }}</p></div>
          </div>
          <template v-if="mode==='remove'">
            <p>确定删除这个方法吗？删除后无法恢复。</p>
            <button class="danger" :disabled="!!busy" @click="change(selected,'remove')">确认删除</button>
          </template>
          <template v-else>
            <p v-if="selected.summary !== selected.profile?.principle">{{ selected.summary }}</p>
            <template v-if="selected.profile">
              <section class="method-section">
                <h4>方法原理</h4>
                <p>{{ selected.profile.principle }}</p>
                <p v-if="selected.profile.when !== selected.profile.principle"><strong>适用时机</strong>{{ selected.profile.when }}</p>
              </section>
              <section class="method-section">
                <h4>{{ selected.category === '综合' ? '讲解风格' : destinationName(selected) }} · 提示与反馈</h4>
                <dl class="method-pairs">
                  <dt>作答前提示</dt><dd>{{ selected.profile.before }}</dd>
                  <dt>作答后核验</dt><dd>{{ selected.profile.after }}</dd>
                </dl>
              </section>
              <section class="method-section">
                <h4>判别要点</h4>
                <ul class="method-checks">
                  <li v-for="(check,i) in selected.profile.checks" :key="i">{{ check }}</li>
                </ul>
                <p v-if="selected.profile.pitfall" class="pitfall"><strong>易错边界</strong>{{ selected.profile.pitfall }}</p>
              </section>
              <section v-if="selected.profile.example?.source" class="method-section">
                <h4>纠错示例</h4>
                <dl class="method-pairs">
                  <dt>原始材料</dt><dd>{{ selected.profile.example.source }}</dd>
                  <dt class="contrast">典型误判</dt><dd>{{ selected.profile.example.contrast }}</dd>
                  <dt class="revision">改正</dt><dd>{{ selected.profile.example.revision }}</dd>
                  <dt>原因</dt><dd>{{ selected.profile.example.why }}</dd>
                </dl>
              </section>
            </template>
            <div v-if="selected.course" class="lesson-source">
              <div><strong>课程参考 · {{ selected.course.teacher }}</strong><span>UP 主 · {{ selected.course.account }}</span></div>
              <span>{{ [selected.course.video, selected.course.part].filter(Boolean).join(' · ') }}</span>
              <span v-if="selected.course.basis">参考范围　{{ selected.course.basis }}</span>
              <a v-if="selected.source" class="art-link" :href="selected.source" target="_blank" rel="noopener noreferrer">查看 B 站原课</a>
            </div>
            <p v-if="selected.source && !selected.course" class="origin">来源 · {{ selected.source }}</p>
            <p v-if="selected.visibility==='public'" class="origin">开放许可 · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a></p>
            <template v-if="mode==='publish'">
              <template v-if="selected.visibility!=='public'">
                <p>发布后，方法内容、来源、署名和导入的附带材料都将公开。请核对后再发布。</p>
                <label>公开署名<input v-model="author" maxlength="48"/></label>
                <label class="consent"><input v-model="rights" type="checkbox"/><span>我确认这是我的原创方法或我有权发布，内容不含课程原文，并同意按 <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a> 许可他人署名使用和改编。</span></label>
                <button class="primary" :disabled="!!busy||!rights||!author.trim()" @click="change(selected,'publish')">确认公开发布</button>
              </template>
              <template v-else>
                <p>转为私有后，方法将从公开市场下架。</p>
                <button class="outline" :disabled="!!busy" @click="change(selected,'publish')">确认转为私有</button>
              </template>
            </template>
            <template v-else>
              <div v-if="selected.installed || selected.mine" class="actions">
                <button v-if="selected.installed" class="outline" :disabled="!!busy || !!loadError" @click="change(selected,'uninstall')">卸载</button>
                <button v-if="selected.mine" class="outline" :disabled="!!busy" @click="show('publish')"><Icon :name="selected.visibility==='public'?'lock':'share'"/>{{ selected.visibility==='public'?'转为私有':'发布到市场' }}</button>
              </div>
              <footer class="actions">
                <button class="ghost" @click="download(selected,false)"><Icon name="download"/>导出 JSON</button>
                <button class="ghost" @click="download(selected,true)"><Icon name="download"/>SKILL.md</button>
                <button v-if="selected.mine" class="remove" :disabled="!!busy" @click="show('remove')">删除</button>
              </footer>
              <div class="apply-bar">
                <span v-if="isActive(selected)" class="live-tag"><Icon name="check"/>已启用</span>
                <button v-if="isActive(selected)" class="outline" :disabled="!!busy || !!loadError" @click="restore(selected.category)">停用</button>
                <button class="market-apply" :disabled="!!busy || !!loadError" @click="applyMethod(selected)">{{ actionLabel(selected) }}<Icon name="arrow"/></button>
              </div>
            </template>
          </template>
        </template>
        <p v-else>此方法暂不可用，请刷新市场后重试。</p>
      </div>
    </dialog>
  </div>
</template>

<style scoped src="./skillMarket.css"></style>
