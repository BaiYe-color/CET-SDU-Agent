<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { personal, type Evidence, type Overview } from '@/api/personal'
import { modules, orderedMetrics, statuses } from './overview'
import FactRows from './FactRows.vue'

const props = defineProps<{ data: Overview, initial?: string }>()
const all = computed(() => orderedMetrics(props.data.metrics))
const areas = computed(() => [...new Set(all.value.map(m => m.module))])
const area = ref(all.value.find(m=>m.id===props.initial)?.module || '')
const ranked = computed(() => all.value.filter(m => !area.value || m.module===area.value))
const selected = ref<string | undefined>(props.initial || ranked.value[0]?.id)
watch(() => props.initial, id => {
  selected.value=id
  area.value=all.value.find(m=>m.id===id)?.module || ''
})
const metric = computed(() => ranked.value.find(m => m.id === selected.value) || ranked.value[0])
const translation = computed(() => metric.value?.translation)
const evidence = ref<Evidence>()
const busy = ref(false)
const error = ref(false)
const retry = ref(0)
const offset = ref(0)
watch(metric, () => { offset.value=0 })
watch([metric, retry, offset], async (_, __, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  error.value = false
  evidence.value = undefined
  if (!metric.value) return
  busy.value = true
  try {
    const result = await personal.evidence(props.data.level, props.data.days, metric.value.id, controller.signal, offset.value)
    if (!controller.signal.aborted) evidence.value = result
  } catch {
    if (!controller.signal.aborted) error.value = true
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}, { immediate:true })
</script>

<template>
  <div class="lr-grid lr-profile">
    <section class="lr-panel">
      <div class="lr-row"><h2>能力画像</h2><span class="lr-note">近 {{ data.days }} 天</span></div>
      <div v-if="areas.length" class="lr-areas" role="group" aria-label="按能力筛选">
        <button v-for="key in ['',...areas]" :key="key" :aria-pressed="area===key" @click="area=key;selected=ranked[0]?.id">
          {{ key ? (modules[key] || key) : '全部' }}
        </button>
      </div>
      <p v-if="!data.metrics.length">暂无记录</p>
      <template v-for="m in ranked" :key="m.id">
        <button class="lr-metric" :aria-pressed="metric?.id === m.id" @click="selected=m.id">
          <span class="lr-row"><strong>{{ m.label }}</strong><b class="lr-num">{{ m.value }}</b></span>
          <span v-if="m.rate != null" class="lr-meter"><i :style="{width: Math.min(100, Math.max(0, m.rate*100)) + '%'}" /></span>
          <span class="lr-row"><span class="lr-note">{{ m.scope }}</span><span class="lr-status" :class="{'lr-good':m.status==='observed'}">{{ statuses[m.status] }}</span></span>
        </button>
        <div v-if="metric?.id === m.id" class="lr-selected">
          <p>{{ m.detail }}</p>
          <p v-if="m.delta_pp != null" class="lr-note">较前一期{{ m.delta_pp === 0 ? '持平' : (m.delta_pp > 0 ? '增加 ' : '减少 ') + Math.abs(m.delta_pp) + ' 个百分点' }}</p>
          <p v-if="m.suggestion" class="lr-next">{{ m.suggestion }}</p>
          <a class="lr-mobile-evidence" href="#lr-evidence" @click.prevent="($refs.evidencePanel as HTMLElement)?.focus()">查看统计依据</a>
        </div>
      </template>
    </section>
    <div v-if="metric" class="lr-stack">
      <section v-if="translation" class="lr-panel lr-translation">
        <div class="lr-row"><h2>翻译训练</h2><span class="lr-note">近 {{ data.days }} 天</span></div>
        <table>
          <thead><tr><th>训练</th><th>提交</th><th>独立首答</th><th>首答已批改</th></tr></thead>
          <tbody><tr v-for="row in translation.counts" :key="row.mode">
            <th>{{ row.label }}</th><td>{{ row.submitted }}</td><td>{{ row.independent }}</td><td>{{ row.assessed }}</td>
          </tr></tbody>
        </table>
        <section class="lr-cohort" v-if="translation.tree && (translation.tree.finished || translation.tree.checks || translation.tree.comparisons)">
          <h3>全文思维树 · 辅助训练</h3>
          <p>完成 {{ translation.tree.finished }} 篇 · 自译 {{ translation.tree.own }} 句 · 参考 {{ translation.tree.routes.reduce((a,b)=>a+b,0) - translation.tree.own }} 句</p>
          <p v-if="translation.tree.finished" class="lr-note">其中 {{ translation.tree.hints }} 句在自己试译前查看了整句参考。</p>
          <p class="lr-note">降级 / 普通 / 精准表达各 {{ translation.tree.routes.join(' / ') }} 句。</p>
          <p v-if="translation.tree.checks">语法复核 {{ translation.tree.checks }} 次，自译句共提示 {{ translation.tree.issues }} 处。</p>
          <p v-if="translation.tree.comparisons">两稿对比 {{ translation.tree.comparisons }} 次，AI 指出 {{ translation.tree.improved }} 处自译句改善。</p>
          <a class="rl-action" href="#/translation?train=passage">换篇独立练习</a>
        </section>
        <div v-for="g in translation.groups" :key="g.label" class="lr-cohort">
          <div class="lr-row"><strong>{{ g.label }} · {{ g.samples }} 篇</strong><b class="lr-num">{{ g.mean }} / 15</b></div>
          <div class="lr-dims"><div v-for="d in g.dimensions" :key="d.label">
            <span>{{ d.label }}　{{ d.mean }}/{{ d.max }}</span>
            <span class="lr-meter"><i :style="{width: d.mean/d.max*100+'%'}" /></span>
          </div></div>
        </div>
        <template v-if="translation.issues.length">
          <h3>首答中提示的问题</h3>
          <p v-for="i in translation.issues" :key="i.label" class="lr-row"><span>{{ i.label }}</span><span class="lr-num">{{ i.count }} 次 · {{ i.topics }} 个专题</span></p>
        </template>
        <div class="lr-actions"><RouterLink :to="'/translation?train='+translation.mode">换题练习 · {{ translation.counts.find(r=>r.mode===translation?.mode)?.label }}</RouterLink></div>
      </section>
      <section id="lr-evidence" ref="evidencePanel" class="lr-panel" tabindex="-1">
        <div class="lr-row"><h2>{{ metric.label }}</h2><span class="lr-status">统计依据</span></div>
        <p v-if="metric.materials || metric.correct != null" class="lr-note">
          <span v-if="metric.materials">{{ metric.materials }} {{ translation ? '个已批改专题' : ['listening','reading'].includes(metric.module) ? '份材料' : '个样本' }}　</span>
          <span v-if="metric.correct != null && metric.total">正确 {{ metric.correct }} / {{ metric.total }}</span>
        </p>
        <p v-if="busy" role="status">正在读取证据…</p>
        <p v-else-if="error" role="alert">无法获取明细。<button @click="retry++">重试</button></p>
        <template v-else-if="evidence?.items.length">
          <p class="lr-note">第 {{ offset+1 }}–{{ offset+evidence.items.length }} 条，共 {{ evidence.total }} 条。</p>
          <div class="lr-scroll"><FactRows :rows="evidence.items" /></div>
          <div v-if="offset || evidence.total > evidence.items.length" class="lr-actions">
            <button :disabled="offset===0" @click="offset=Math.max(0,offset-20)">上一页</button>
            <button :disabled="offset+evidence.items.length>=evidence.total" @click="offset+=evidence.items.length">下一页</button>
          </div>
        </template>
        <p v-else>所选时段暂无相关记录。</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.lr-areas {display:flex; flex-wrap:wrap; gap:6px; margin-bottom:14px}
.lr-translation table {width:100%; border-collapse:collapse; font-size:clamp(12px,1.2vw,14px)}
.lr-translation :is(th,td) {text-align:right; padding:8px 0; border-bottom:1px solid var(--rl-line); font-variant-numeric:tabular-nums}
.lr-translation th:first-child {text-align:left}
.lr-cohort {padding:12px 0; border-bottom:1px solid var(--rl-line)}
.lr-dims {display:grid; grid-template-columns:repeat(2,1fr); gap:10px 20px; margin-top:10px; font-size:13px}
.lr-translation .lr-actions {margin-top:16px}
</style>
