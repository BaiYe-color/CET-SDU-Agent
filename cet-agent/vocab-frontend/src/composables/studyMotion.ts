import { computed, ref } from 'vue'

const system = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const reduced = ref(!!system?.matches)
export const motionAllowed = computed(() => !reduced.value)
export const systemReduced = computed(() => reduced.value)

function apply() {
  document.documentElement.dataset.studyMotion = motionAllowed.value ? 'on' : 'off'
}
function sync() {
  reduced.value = !!system?.matches
  apply()
}
system?.addEventListener('change', sync)
if (import.meta.hot) import.meta.hot.dispose(() => system?.removeEventListener('change', sync))
apply()
