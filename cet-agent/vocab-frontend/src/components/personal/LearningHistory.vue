<script setup lang="ts">
import { ref, watch } from 'vue'
import { personal, type Fact, type Level } from '@/api/personal'
import { kinds, modules } from './overview'
import FactRows from './FactRows.vue'

const props = defineProps<{ level: Level, version: string }>()
const days = ref(30)
const moduleId = ref('')
const kind = ref('')
const source = ref('')
const rows = ref<Fact[]>([])
const total = ref(0)
const retry = ref(0)
const batch = ref(0)
const busy = ref(false)
const failed = ref(false)
const size = 30
watch([days, moduleId, kind, source, () => props.version], () => {
  rows.value = []
  total.value = 0
  batch.value = 0
}, { flush:'sync' })
watch([days, moduleId, kind, source, retry, batch, () => props.version], async (_, __, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  failed.value = false
  busy.value = true
  try {
    const result = await personal.timeline(props.level, {
      days: days.value, offset: rows.value.length, limit: size, kind: kind.value, module: moduleId.value, source: source.value
    }, controller.signal)
    if (!controller.signal.aborted) {
      rows.value.push(...result.items)
      total.value = result.total
    }
  } catch {
    if (!controller.signal.aborted) failed.value = true
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}, { immediate:true })
</script>

<template>
  <section class="lr-panel">
    <div class="lr-row"><h2>学习轨迹</h2><span class="lr-note"><template v-if="total">{{ total }} 条记录 · </template>北京时间 04:00 换日</span></div>
    <div class="lr-filters">
      <label>时间范围<select v-model.number="days"><option v-for="n in [7,30,90]" :key="n" :value="n">近 {{ n }} 天</option><option :value="0">全部时间</option></select></label>
      <label>功能模块<select v-model="moduleId"><option value="">全部模块</option><option v-for="(label,id) in modules" :key="id" :value="id">{{ label }}</option></select></label>
      <label>作答条件<select v-model="kind"><option value="">全部条件</option><option v-for="(label,id) in kinds" :key="id" :value="id">{{ label }}</option></select></label>
      <label>材料来源<select v-model="source"><option value="">全部来源</option><option value="exam">真题</option><option value="ai">AI 生成</option></select></label>
    </div>
    <FactRows :rows="rows" grouped />
    <p v-if="busy" role="status">正在加载练习记录…</p>
    <p v-else-if="failed" role="alert">记录未能载入。<button @click="retry++">重试</button></p>
    <button v-else-if="rows.length < total" class="lr-wide" @click="batch++">继续加载</button>
    <p v-else-if="!rows.length">当前筛选下暂无记录。</p>
  </section>
</template>
