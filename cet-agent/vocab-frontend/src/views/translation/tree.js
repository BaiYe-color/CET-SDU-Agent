import { shallowRef, watchEffect } from 'vue'
import { translationMethod } from './translationMethod'
import { compact, treeKey, treePrefix } from './treeStore'
import library from './topics.json'
import builtins from './corpus.json'
import { trackLearning } from '@/utils/learningTrail'

// Each mounted tab owns its DOM, material list, listeners and graphics resources.
export function mountTree(root, book, incoming, showSettings, examDraft) {
  const corpus = [...builtins]
  const life = new AbortController()
  const panel = document.createElement('div')
  panel.className = 'tree-shell'
  panel.innerHTML = `<div id="top"><div id="topic-label"></div><div id="tools"  role="group" aria-label="思维树工具"></div></div>
 <div id="workspace"></div><dialog id="dialog" aria-labelledby="dialog-title"></dialog>
 <div id="notice" role="status" hidden></div>`
  root.append(panel)
  function syncTheme() {
    panel.dataset.theme = document.documentElement.dataset.theme || 'light'
    panel.dataset.studyMotion = document.documentElement.dataset.studyMotion || 'on'
  }
  syncTheme()
  const prefs = new MutationObserver(syncTheme)
  prefs.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-study-motion']
  })

  const $ = (id) => root.getElementById(id)
  const material = shallowRef()
  const stopMethod = watchEffect(() => {
    const input = material.value
    const target = $('translation-method')
    if (!target || !input) return
    const note = translationMethod(input)
    target.hidden = !note
    target.textContent = note ? note.title + ' · ' + note.text : ''
  })
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    )
  const icons = {
    checkbook:
      '<rect x="5" y="4" width="15" height="18" rx="3"/><path d="M9 3h7v4H9zM8.7 14l2.6 2.6 5.4-5.8"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16V4h12"/>',
    ok: '<path d="m5 12 4 4L20 5"/>',
    close: '<path d="M6 6l12 12M6 18 18 6"/>',
    record:
      '<path d="M6 3h14v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM4 19c0-2 2-2 3-2h12M9 7h6m-6 4h4"/>',
    edit: '<path d="M3 16 16.4 2.6a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L8 21H3zM14 5l5 5"/>',
    tree: '<path d="M12 6v12m-9 0v-5q0-2 2-2h14q2 0 2 2v5"/><circle cx="12" cy="4" r="2"/><circle cx="3" cy="20" r="2"/><circle cx="12" cy="20" r="2"/><circle cx="21" cy="20" r="2"/>'
  }
  const icon = (k) =>
    `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${icons[k] || ''}</svg>`
  const btn = (act, content, cls = '', label = '') =>
    `<button type="button" class="${cls}" data-act="${act}" ${label ? 'aria-label="' + esc(label) + '" title="' + esc(label) + '"' : ''}>${content}</button>`

  const grade = (b) => (b === 'cet4' ? '四级' : '六级')
  const order = (n) => ['', '一', '二', '三'][n] || n
  const source = (d) =>
    d.id ? `${d.year} 年 ${d.month} 月${grade(d.book)}真题 · 第${order(d.set)}套` : '自选原文'
  const letters = 'ABC'
  const reduce = () =>
    document.documentElement.dataset.studyMotion === 'off' ||
    matchMedia('(prefers-reduced-motion:reduce)').matches
  const node = $('workspace')
  const dialog = $('dialog')
  const memory = new Map()
  let doc,
    parts,
    rows,
    cursor = 0,
    view = 'cover',
    signal,
    toastId,
    backFocus = null
  const step = () => rows[cursor]
  const resultOf = (s, i) => s.options[rows[i].accepted]
  const combined = () =>
    parts
      .map((s, i) => (rows[i].useDraft ? rows[i].committed : resultOf(s, i).en))
      .map((line) => line.trim())
      .join(' ')
  const complete = () => rows.filter((r) => r.accepted !== null).length
  const makeRow = () => ({
    accepted: null,
    chosen: null,
    drafts: ['', '', ''],
    reveal: [false, false, false],
    word: '',
    checked: false,
    useDraft: false,
    committed: '',
    prefer: false
  })
  const textOf = (d) => d.sentences.map((s) => s.zh).join('')
  const storageKey = (d) => treeKey(d.book, textOf(d))
  const progressKey = (d) => storageKey(d) + ':rows'
  const lastKey = treePrefix(book) + 'last'
  const level = book === 'cet4' ? 'CET-4' : 'CET-6'
  const customDocs = []
  let initial,
    comparison,
    logged,
    saveWarning = false
  function cache(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      if (!saveWarning) {
        saveWarning = true
        toast('本机空间不足，新的思维树记录可能无法保存。')
      }
    }
  }
  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key))
    } catch {
      return null
    }
  }
  function restoreCustom() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(treePrefix(book)) || !key.endsWith(':doc')) continue
        const d = read(key)
        if (
          d?.book !== book ||
          d.id ||
          typeof d.title !== 'string' ||
          !Array.isArray(d.sentences) ||
          d.sentences.length < 2 ||
          d.sentences.length > 8 ||
          !d.sentences.every(
            (s) =>
              typeof s?.zh === 'string' &&
              typeof s.focus === 'string' &&
              s.zh.includes(s.focus) &&
              Array.isArray(s.options) &&
              s.options.length === 3 &&
              s.options.every(
                (o) =>
                  Array.isArray(o.aliases) &&
                  ['method', 'idea', 'en', 'hint', 'reason', 'grammar'].every(
                    (k) => typeof o[k] === 'string'
                  )
              )
          )
        )
          continue
        if (key === storageKey(d) + ':doc') customDocs.push(d)
      }
    } catch {}
  }
  function persist() {
    if (!doc) return
    cache(progressKey(doc), rows)
  }
  function firstDraft(d) {
    const notebook = read('cet:translation:1:' + level)
    const id = d.id || topicFor(textOf(d)) || d.topicId
    return id ? notebook?.items?.[id + ':passage:0']?.attempts?.[0] : null
  }
  function topicFor(text) {
    const notebook = read('cet:translation:1:' + level)
    const options = [
      ...(notebook?.generated || []),
      ...library.map((t) => ({
        ...t,
        sentences: book === 'cet4' ? t.sentences.slice(0, 5) : t.sentences
      }))
    ]
    return options.find((d) => compact(textOf(d)) === compact(text))?.id
  }
  function record(action, step, extra = {}) {
    const stats = {
      own: rows.filter((r) => r.useDraft).length,
      routes: [0, 1, 2].map((i) => rows.filter((r) => r.accepted === i).length),
      hints: rows.filter((r) => r.referenceFirst).length,
      ...extra
    }
    void trackLearning('translation', action, book, {
      mode: 'tree',
      assisted: true,
      step,
      tree: stats,
      material_id: doc.id || doc.topicId || 'tree-' + storageKey(doc).split(':').pop(),
      source: doc.id ? 'exam' : 'ai'
    })
  }
  function assist() {
    if (!logged.hint) {
      logged.hint = true
      cache(storageKey(doc) + ':seen', true)
      cache(storageKey(doc) + ':log', logged)
      record('hint', 'path')
    }
  }
  // A correction is linked only when the original quote identifies one sentence
  // and both texts have the same number of sentences. Otherwise keep it global.
  function issuesFor(i) {
    const lines = initial?.answer?.trim().split(/(?<=[.?!])\s+(?=[A-Z"“])/u)
    if (lines?.length !== parts.length) return []
    return (initial.feedback?.changes || []).filter(
      (c) =>
        c.kind !== '优化' &&
        c.quote &&
        lines[i].includes(c.quote) &&
        lines.filter((l) => l.includes(c.quote)).length === 1
    )
  }
  function focusPanel(i) {
    const issues = issuesFor(i)
    return issues.length
      ? '<aside class="revision-focus"><b>初稿核对 · 按句序匹配</b>' +
          issues
            .map(
              (c) =>
                '<p>' +
                esc(c.kind) +
                ' · <span lang="en">' +
                esc(c.quote) +
                '</span>　' +
                esc(c.reason) +
                '</p>'
            )
            .join('') +
          '</aside>'
      : ''
  }
  function firstPanel(expand = false) {
    if (!initial?.answer) return ''
    const f = initial.feedback
    const issues = (f?.changes || []).filter((c) => c.kind !== '优化')
    const list = issues
      .map(
        (c) =>
          '<li><strong>' +
          esc(c.kind) +
          '</strong> ' +
          esc(c.quote) +
          ' · ' +
          esc(c.reason) +
          '</li>'
      )
      .join('')
    return (
      '<details class="first-draft" ' +
      (expand ? 'open' : '') +
      '><summary>' + (initial === examDraft ? '限时模考 · 原译文' : '段落实战 · 初稿') +
      (issues.length ? ' / ' + issues.length + ' 处待核对' : '') +
      '</summary>' +
      '<p lang="en">' +
      esc(initial.answer) +
      '</p>' +
      (f ? '<p>' + esc(f.summary) + '</p>' : '') +
      (list ? '<ul>' + list + '</ul>' : '') +
      '</details>'
    )
  }
  function resultBox(showFirst = true) {
    if (!initial?.answer) return ''
    const c =
      comparison?.at === initial.at && comparison?.text === combined() ? comparison.data : null
    return (
      (showFirst ? firstPanel(true) : '') +
      '<section class="compare"><h3>初稿与修改稿</h3>' +
      (c
        ? '<p>' +
          esc(c.summary) +
          '</p>' +
          c.changes
            .map(
              (change) =>
                '<div class="issue"><b>第 ' +
                (change.index + 1) +
                ' 句 · ' +
                esc(change.status) +
                (rows[change.index]?.useDraft ? '' : ' · 参考译文') +
                '</b><p lang="en"><del>' +
                esc(change.before || '初稿未译') +
                '</del> → ' +
                esc(change.after) +
                '</p><p>' +
                esc(change.reason) +
                '</p></div>'
            )
            .join('') +
          '<p><strong>下次独立练习</strong>　' +
          esc(c.next_step) +
          '</p>'
        : '<p class="note">原文、初稿和修改稿将发送至主模型，首答成绩不变。</p>' +
          btn('compare', 'AI 对比两稿', 'primary') +
          '<p role="status" id="compare-status"></p>') +
      '</section>'
    )
  }
  async function compare() {
    const status = $('compare-status')
    if (signal || !status || !initial?.answer) return
    const request = (signal = new AbortController())
    const timeout = setTimeout(() => request.abort(), 105000)
    status.textContent = '正在核对信息、用词、语法和衔接…'
    const lines = parts.map((s, i) => lineAt(i))
    try {
      const response = await fetch('/api/translation-paths/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: textOf(doc),
          original: initial.answer,
          lines,
          borrowed: rows.map((r) => !r.useDraft)
        }),
        signal: request.signal
      })
      const data = await response.json()
      if (signal !== request || !status.isConnected) return
      if (response.status === 503) {
        modelSetup(status)
        return
      }
      if (!response.ok) {
        status.textContent =
          typeof data.detail === 'string' ? data.detail : '暂时无法对比，请重试。'
        return
      }
      comparison = { at: initial.at, text: combined(), data }
      cache(storageKey(doc) + ':comparison', comparison)
      record('review', 'compare', {
        improved: new Set(
          data.changes
            .filter((c) => c.status === '改善' && rows[c.index]?.useDraft)
            .map((c) => c.index)
        ).size
      })
      status.parentElement.outerHTML = resultBox(false)
    } catch {
      status.textContent = '暂未收到对比结果，请稍后重试。'
    } finally {
      clearTimeout(timeout)
      if (signal === request) signal = undefined
    }
  }
  function restore(d) {
    try {
      const data = read(progressKey(d))
      if (!Array.isArray(data) || data.length !== d.sentences.length) return
      let locked = false
      for (const r of data) {
        if (!r || ![r.chosen, r.accepted].every((x) => x === null || [0, 1, 2].includes(x))) return
        if (locked && (r.accepted !== null || r.chosen !== null)) return
        if (![r.drafts, r.reveal].every((x) => Array.isArray(x) && x.length === 3)) return
        if (
          !r.drafts.every((t) => typeof t === 'string' && t.length <= 1600) ||
          ![r.useDraft, r.prefer, ...r.reveal, r.checked].every((x) => typeof x === 'boolean')
        )
          return
        if (typeof r.word !== 'string' || r.word.length > 250) return
        if (
          typeof r.committed !== 'string' ||
          r.committed.length > 1600 ||
          (r.useDraft && !r.committed.trim())
        )
          return
        if (r.accepted === null) locked = true
      }
      memory.set(d, data)
    } catch {}
  }
  restoreCustom()
  corpus.push(...customDocs)
  corpus.forEach(restore)
  const toast = (text) => {
    clearTimeout(toastId)
    $('notice').textContent = text
    $('notice').hidden = false
    toastId = setTimeout(() => ($('notice').hidden = true), 2500)
  }
  const code = (n) => String(n).padStart(2, '0')
  const goTop = () => {
    const tabs = root.host.closest('.tr')?.querySelector('.tr-nav')
    if (tabs && tabs.getBoundingClientRect().top < 0) tabs.scrollIntoView({ block: 'start' })
  }

  const sky = (() => {
    const host = document.createElement('section')
    host.className = 'sky'
    host.setAttribute('aria-label', '三维翻译思维树')
    host.innerHTML = `<div class="canvas"></div><div class="scale" aria-hidden="true"></div><div class="stars"></div><div class="orbs"></div><div class="pins"></div><div class="sky-caption"></div><div class="guide"><span aria-hidden="true"></span><button type="button" class="home" title="恢复初始视角">复位视角</button></div><div class="bubble" role="status" hidden></div>`
    const at = (s) => host.querySelector('.' + s)
    const layer = at('canvas'),
      pins = at('pins'),
      bubble = at('bubble')
    let busy = false,
      failed = false,
      engine,
      hovered = -1,
      state = 'single',
      info = [],
      visible = true,
      signature = '',
      active = null
    const onScreen = () =>
      visible && host.isConnected && !document.hidden && (!dialog.open || dialog.contains(host))
    const mapMode = () => state === 'map'
    const showChoice = (i) => {
      const el = info[i]
      if (!el || el.locked) return
      if (state === 'cover') {
        if (complete() === parts.length) finish()
        else {
          practice(cursor)
          if (el.index >= 0) choose(el.index)
        }
        return
      }
      if (el.index === -1) {
        if (mapMode()) practice(el.level)
        else act('original')
        return
      }
      if (mapMode()) practice(el.level, false)
      choose(el.index)
    }
    function hover(i, preview = true) {
      if (hovered === i) return
      hovered = i
      const el = info[i]
      layer.classList.toggle('hot', !!el && !el.locked)
      for (const n of info) n.pin.classList.toggle('hot', el === n)
      for (const n of root.querySelectorAll('.route-choice'))
        n.classList.toggle('pointed', !!el && !mapMode() && +n.dataset.route === el.index)
      if (!el || !preview || el.locked) {
        bubble.hidden = true
        return
      }
      const s = parts[el.level],
        opt = s.options[el.index]
      bubble.textContent =
        el.index === -1
          ? s.zh
          : mapMode()
            ? `第 ${el.level + 1} 句 · ${s.focus} · ${opt.method}`
            : opt.idea
      bubble.classList.toggle(
        'under',
        el.index === -1 || (mapMode() && el.y < host.offsetHeight * 0.43)
      )
      bubble.hidden = false
    }
    function shade() {
      for (const n of info) {
        n.lit =
          !n.locked &&
          n.index >= 0 &&
          (mapMode() ? (rows[n.level].accepted ?? rows[n.level].chosen) : active) === n.index
        n.pin.classList.toggle('on', n.lit)
        if (n.index >= 0) n.pin.setAttribute('aria-pressed', String(n.lit))
      }
    }
    function pin(s, i, j) {
      const locked = i > complete()
      const t = document.createElement('button')
      t.type = 'button'
      t.className = 'sky-pin ' + (j < 0 ? 'rootpin' : 'twigpin')
      const name = j < 0 ? s.focus : s.options[j].method
      t.title = ''
      t.disabled = locked
      t.setAttribute('aria-label', `第 ${i + 1} 句，${name}${locked ? '，待练习' : ''}`)
      t.innerHTML = mapMode()
        ? j < 0
          ? `<b>${code(i + 1)}</b> ${esc(s.focus)}`
          : letters[j]
        : j < 0
          ? esc(name)
          : `<em>${letters[j]}</em>${esc(name)}`
      const id = info.length
      t.addEventListener('click', () => showChoice(id))
      t.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'touch') hover(id)
      })
      t.addEventListener('pointerleave', () => hover(-1))
      t.addEventListener('focus', () => {
        if (t.matches(':focus-visible')) hover(id)
      })
      t.addEventListener('blur', () => hover(-1))
      pins.append(t)
      info.push({ index: j, pin: t, level: i, locked, x: 0, y: 0 })
    }
    function flat() {
      at('orbs').innerHTML = info
        .map(
          (n, i) =>
            `<button type="button" tabindex="-1" class="pearl ${n.index < 0 ? 'sun' : ''}${n.lit ? ' lit' : ''}" aria-label="${esc(n.pin.getAttribute('aria-label'))}" data-pearl="${i}"${n.locked ? ' disabled' : ''}></button>`
        )
        .join('')
      for (const t of at('orbs').children)
        t.addEventListener('click', () => showChoice(+t.dataset.pearl))
      flatLocate()
    }
    function flatLocate() {
      const w = host.clientWidth,
        h = host.clientHeight
      if (!w || !h || engine) return
      const size = mapMode()
        ? Math.min(w * 0.045, (h / parts.length) * 0.21)
        : Math.min(w * 0.144, h * 0.188)
      let paths = ''
      for (const [i, n] of info.entries()) {
        const root = n.index < 0
        const y = mapMode()
          ? (h * (n.level + (root ? 0.25 : 0.73))) / parts.length
          : h * (root ? 0.285 : n.index === 1 ? 0.647 : 0.595)
        const x = mapMode()
          ? w * (root ? 0.38 : 0.22 + 0.26 * n.index)
          : w * (root ? 0.5 : 0.18 + 0.32 * n.index)
        const d = size * (root ? 1.17 : 0.85)
        n.pin.style.visibility = ''
        const orb = at('orbs').children[i]
        if (!orb) continue
        Object.assign(orb.style, {
          left: x + 'px',
          top: y + 'px',
          width: d + 'px',
          height: d + 'px'
        })
        n.x = x
        n.y = y
        locate(n, x, y, d * 0.5, w, h)
        const p = !root
          ? info[i - 1 - n.index]
          : mapMode() && i > 0
            ? info[i - 3 + (rows[n.level - 1].accepted ?? 1)]
            : null
        if (p)
          paths += `<path d="M${p.x},${p.y} C${p.x},${(p.y + y) / 2} ${x},${(p.y + y) / 2} ${x},${y}" fill="none" stroke="${n.lit || (root && !n.locked) ? '#e07639' : '#8fbeb885'}" stroke-width="${n.lit ? 3 : 1.6}"/>`
      }
      at('stars').innerHTML = `<svg viewBox="0 0 ${w} ${h}">${paths}</svg>`
    }
    function locate(n, x, y, r, w, h) {
      let tx = mapMode() ? (n.index < 0 ? x - r - 10 : x + r + 6) : x
      if (!mapMode() && x > 0 && x < w) {
        const extent = n.pin.offsetWidth / 2 + 4
        tx = Math.max(extent, Math.min(tx, w - extent))
      }
      const ty = mapMode() ? y : n.index < 0 ? y - r - 15 : y + r + 14
      n.pin.style.transform = `translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0) translate(${!mapMode() ? '-50%' : n.index < 0 ? '-100%' : '0'},${mapMode() ? '-50%' : n.index < 0 ? '-100%' : '0'})`
      n.pin.hidden = tx < 0 || tx > w || ty < 0 || ty > h
    }
    function fallback() {
      if (failed || life.signal.aborted) return
      failed = true
      engine?.destroy()
      engine = null
      layer.replaceChildren()
      host.classList.remove('live')
      host.classList.add('still')
      flat()
    }
    function init() {
      if (engine || busy || failed) return
      busy = true
      import('./treeScene.js')
        .then(prepare)
        .then((instance) => {
          if (failed || life.signal.aborted) {
            instance.destroy()
            return
          }
          engine = instance
          host.classList.add('live')
          engine.arrange()
          engine.animate()
        })
        .catch(fallback)
    }
    function mountHere(parent, kind = 'single') {
      state = kind
      active = step()?.chosen ?? null
      if (parent !== host.parentElement) parent.append(host)
      const sig =
        kind + ':' + cursor + ':' + (doc.id || doc.title) + ':' + complete() + ':' + parts.length
      hover(-1)
      if (sig !== signature || !doc.id) {
        signature = sig
        host.classList.toggle('overview', mapMode())
        pins.replaceChildren()
        info = []
        parts.forEach((s, i) => {
          if (mapMode() || i === cursor) for (let j = -1; j < 3; j++) pin(s, i, j)
        })
        at('sky-caption').textContent = mapMode()
          ? '全文路径'
          : `SENTENCE   ${code(cursor + 1)} / ${code(parts.length)}`
        shade()
        if (engine) engine.arrange()
        else flat()
      } else shade()
      init()
      engine?.resize()
    }
    function select(j) {
      const last = active
      active = j
      hover(-1)
      shade()
      if (engine) engine.flow(last, j)
      else flat()
    }
    function dismount() {
      host.remove()
      signature = ''
      hover(-1)
    }
    const watch = new ResizeObserver(() => (engine ? engine.resize() : flatLocate()))
    watch.observe(host)
    const visibility = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting
      engine?.wake()
    })
    visibility.observe(host)
    at('home').addEventListener('click', () => engine?.reset())
    document.addEventListener('visibilitychange', () => engine?.wake(), { signal: life.signal })
    life.signal.addEventListener('abort', () => {
      failed = true
      watch.disconnect()
      visibility.disconnect()
      engine?.destroy()
      engine = null
      host.remove()
    })

    async function prepare(T) {
      if (life.signal.aborted) throw Error()
      const { Vector3: V, Color: C, MathUtils: M } = T
      const canvas = document.createElement('canvas')
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        powerPreference: 'low-power'
      })
      if (!gl) throw Error()
      layer.append(canvas)
      const renderer = new T.WebGLRenderer({
        canvas,
        alpha: true,
        context: gl,
        antialias: true,
        powerPreference: 'low-power'
      })
      canvas.addEventListener('webglcontextlost', fallback, { once: true })

      renderer.outputColorSpace = T.SRGBColorSpace

      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      const software =
        debug &&
        /SwiftShader|llvmpipe|Software|Basic Render/i.test(
          gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        )
      const scene = new T.Scene(),
        camera = new T.PerspectiveCamera(38, 1, 0.15, 105)

      const home = new V(0, 2.27, 11.74)
      camera.position.copy(home)
      const controls = new T.OrbitControls(camera, canvas)
      controls.enableDamping = true
      controls.dampingFactor = 0.095
      controls.rotateSpeed = 0.49
      controls.zoomSpeed = 0.62
      controls.minDistance = 6
      controls.maxDistance = 21
      controls.minPolarAngle = 0.51
      controls.maxPolarAngle = 2.28
      controls.screenSpacePanning = true
      controls.saveState()
      scene.add(new T.HemisphereLight(0xfff7e8, 0x65726e, 1.65))

      const lights = [
        [0xffead1, 2.95, -4, 7, 4],
        [0xffedd6, 0.7, 5, 1, 3],
        [0xc6ded7, 1.2, 1, 4, -5]
      ]
      for (const [color, p, x, y, z] of lights) {
        const l = new T.DirectionalLight(color, p)
        l.position.set(x, y, z)
        scene.add(l)
      }
      const branchGroup = new T.Group()
      scene.add(branchGroup)

      const clip = new V(),
        pointer = new T.Vector2(),
        ray = new T.Raycaster()
      const smooth = (t) => M.smoothstep(t, 0, 1)
      // One shared set of machined rings and dial marks for every branch.
      const pearl = new T.SphereGeometry(1, 18, 14)
      const facet = new T.IcosahedronGeometry(0.55, 1)
      const hoop = new T.TorusGeometry(0.78, 0.026, 6, 80)
      const bezel = new T.TorusGeometry(0.99, 0.014, 5, 96)
      const pointerArc = new T.TorusGeometry(0.995, 0.043, 6, 32, Math.PI * 0.41)
      const marks = []
      for (let k = 0; k < 48; k++) {
        const angle = (k * Math.PI) / 24
        for (const r of [k % 6 === 0 ? 0.81 : 0.89, 0.96])
          marks.push(new V(r * Math.cos(angle), r * Math.sin(angle), 0))
      }
      const dial = new T.BufferGeometry().setFromPoints(marks)
      const hitMat = new T.MeshBasicMaterial({ visible: false })
      function tint(o, scheme) {
        if (o.scheme === scheme) return
        o.scheme = scheme
        const primary = scheme === 'gold' || scheme === 'jade'
        const tone = primary
          ? 0xe07639
          : scheme === 'faint'
            ? 0x82918a
            : [0xb48f39, 0x448983, 0x67776d][o.n.index]
        o.mats.body.color.set(tone)
        o.mats.ring.color.set(primary ? 0xb65923 : tone)
        o.mats.tick.color.set(primary ? 0xd77738 : 0x78968e)
        o.mats.ring.opacity = scheme === 'faint' ? 0.55 : 1
        o.mats.tick.opacity = scheme === 'faint' ? 0.38 : 0.8
      }

      let link = null,
        objects = [],
        wires = [],
        targets = [],
        width = 0,
        height = 0,
        arrival = null,
        disposed = false,
        last = 0,
        epoch = 0,
        want = true,
        raf = 0,
        clock = 0,
        down = null,
        stacked = false,
        ratio = 0
      function orb(n, i, small) {
        const g = new T.Group()
        const mats = {
          body: new T.MeshStandardMaterial({ flatShading: true, roughness: 0.82, metalness: 0.13 }),
          ring: new T.MeshBasicMaterial({ transparent: true }),
          tick: new T.LineBasicMaterial({ transparent: true })
        }
        const spin = []
        const core = new T.Mesh(facet, mats.body)
        core.scale.setScalar(small ? 1.35 : 1)
        g.add(core)
        const face = new T.Group()
        face.rotation.x = -0.19
        face.add(new T.Mesh(bezel, mats.ring))
        if (!small) {
          face.add(new T.LineSegments(dial, mats.tick))
          for (const angle of [0, Math.PI]) {
            const arc = new T.Mesh(pointerArc, mats.ring)
            arc.rotation.z = angle
            face.add(arc)
          }
          const ring = new T.Mesh(hoop, mats.ring)
          ring.rotation.set(0.7, 0.35, -0.4)
          face.add(ring)
          spin.push({ mesh: ring, speed: 0.16 }, { mesh: core, speed: -0.09 })
        }
        g.add(face)
        const hit = new T.Mesh(pearl, hitMat)
        hit.userData.id = i
        hit.scale.setScalar(1.15)
        g.add(hit)
        targets.push(hit)
        branchGroup.add(g)
        return { g, mats, n, spin, base: new V(), mag: 1, r: 1, scheme: '' }
      }

      const scatter = new T.Group()
      scene.add(scatter)
      const pulse = new T.Mesh(pearl, new T.MeshBasicMaterial({ color: 0xe07639 }))
      scatter.add(pulse)

      scatter.visible = false
      function arc(i, j, fromRoot) {
        const a = objects[i].base,
          b = objects[j].base,
          n = info[j],
          dy = b.y - a.y,
          dx = b.x - a.x
        const path = new T.CubicBezierCurve3(
          a.clone(),
          new V(a.x + dx * 0.17, a.y + dy * 0.66, a.z + 0.26),
          new V(b.x - dx * 0.09, b.y - dy * 0.58, b.z - 0.03),
          b.clone()
        )
        const thickness = stacked ? 0.014 : 0.017
        const geom = new T.TubeGeometry(path, stacked ? 29 : 68, thickness, 7, false)
        const ink = new T.MeshBasicMaterial({ transparent: true, opacity: 0.65, depthWrite: false })
        const tube = new T.Mesh(geom, ink)
        branchGroup.add(tube)
        wires.push({ tube, ink, n, path, fromRoot })
      }
      function continuation(wid) {
        const side = rows[cursor - 1].accepted
        const x = wid * [-0.24, 0.13, 0.24][side]
        const a = new V(x, 5.08, 0.61),
          b = objects[0].base.clone()
        const path = new T.CubicBezierCurve3(
          a,
          new V(x, 3.5, 0.45),
          new V(x * 0.66, 2.36, -0.15),
          b
        )
        const tube = new T.Mesh(
          new T.TubeGeometry(path, 55, 0.019, 7, false),
          new T.MeshBasicMaterial({
            color: new C(0xd4ae53).multiplyScalar(1.34),
            transparent: true,
            opacity: 0.84
          })
        )
        branchGroup.add(tube)
        link = { tube, path }
      }
      function clear() {
        if (link) {
          link.tube.geometry.dispose()
          link.tube.material.dispose()
          link = null
        }
        for (const o of objects) {
          for (const m of Object.values(o.mats)) m.dispose()
        }
        for (const a of wires) {
          a.tube.geometry.dispose()
          a.ink.dispose()

          a.base?.geometry.dispose()
          a.base?.material.dispose()
        }
        objects = []
        targets = []
        wires = []
        branchGroup.clear()
        arrival = null
        scatter.visible = false
      }

      const fit = () => {
        const w = host.clientWidth,
          h = host.clientHeight
        if (!w || !h) return false
        if (w === width && h === height) return true
        width = w
        height = h
        ratio = Math.min(
          window.devicePixelRatio || 1,
          software ? 1 : 1.85,
          Math.sqrt((software ? 352000 : 1350000) / (w * h))
        )
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setPixelRatio(ratio)
        renderer.setSize(w, h, false)

        return true
      }
      function reset() {
        controls.reset()
        controls.update()
        want = true
        wake()
      }
      function arrange() {
        if (!host.isConnected || !fit()) return
        clear()
        stacked = mapMode()
        controls.reset()
        controls.update()
        objects = info.map((n, i) => orb(n, i, stacked))
        const wid = Math.min(16, (8.18 * width) / height),
          count = parts.length,
          pitch = 7.6 / count
        const rr = Math.min(0.993, wid * 0.087)
        for (const [i, o] of objects.entries()) {
          const n = o.n,
            k = n.index,
            root = k < 0
          if (stacked) {
            const line = 3.84 - pitch * n.level
            const x = root ? 0.048 * wid : (k - 1) * wid * 0.299
            o.base.set(
              x,
              line - (root ? 0.19 : 0.68) * pitch,
              root ? -0.01 : k === 1 ? 0.28 : -0.15
            )
            o.r = Math.min(pitch * (root ? 0.15 : 0.113), wid * 0.047)
          } else {
            o.base.set(
              root ? 0 : wid * (k - 1) * 0.316,
              root ? 1.72 : k === 1 ? -0.985 : -0.92,
              root ? 0.06 : k === 1 ? 0.92 : -0.455
            )
            o.r = rr * (root ? 1 : 0.762)
          }
          o.g.position.copy(o.base)
          o.g.scale.setScalar(o.r)
          if (!root) arc(i - 1 - k, i, true)
          else if (i > 0)
            arc(i - 3 + (rows[n.level - 1].accepted ?? rows[n.level - 1].chosen ?? 1), i, false)
        }
        if (!stacked && cursor > 0 && state === 'single') continuation(wid)

        epoch = performance.now()
        want = true
        paint(epoch, true)
        wake()
      }
      function resize() {
        if (!host.isConnected) return
        if (host.clientWidth !== width || host.clientHeight !== height || !objects.length) arrange()
        want = true
        wake()
      }
      function flow(from, to) {
        arrival = reduce() || from === to || stacked ? null : { from, to, begin: performance.now() }
        want = true
        wake()
      }
      function travel(t) {
        if (!arrival || reduce()) {
          arrival = null
          scatter.visible = false
          if (!link || reduce() || t - epoch > 850) return
          const u = M.smootherstep(t - epoch, 0, 850)
          scatter.visible = true
          pulse.position.copy(link.path.getPointAt(u))
          pulse.scale.setScalar(0.075)

          return
        }
        const gap = arrival.from !== null ? 510 : 0
        const elapsed = t - arrival.begin
        const forward = elapsed >= gap
        const k = forward ? arrival.to : arrival.from
        const u = M.clamp(forward ? (elapsed - gap) / 725 : elapsed / 510, 0, 1)
        if (k === null || !wires[k] || (forward && u >= 1)) {
          scatter.visible = false
          arrival = null
          return
        }
        scatter.visible = true
        const point = wires[k].path
        const progress = 0.15 * u + 0.85 * smooth(u)
        const v = forward ? progress : 1 - progress
        pulse.position.copy(point.getPointAt(v))
        pulse.scale.setScalar(0.065 + 0.035 * Math.sin(Math.PI * progress))
      }

      function placePins() {
        const movingView =
          home.distanceToSquared(camera.position) > 0.014 || controls.target.lengthSq() > 0.014
        if (stacked && !movingView) {
          for (const n of info) {
            n.pin.style.visibility = ''
            locate(n, n.x, n.y, n.radius, width, height)
          }
          return
        }
        const safeWidth = width - 7
        const available = info.filter((n) => !n.pin.hidden)
        const dims = available.map((n) => [n, n.pin.offsetWidth * 0.5, n.pin.offsetHeight * 0.5])
        const space = stacked
          ? []
          : [
              [width - 62, height - 35, 60, 32],
              [48, 26, 48, 25]
            ]
        const priority = (n) => (n.lit ? -2 : n.index < 0 ? -1 : 0)
        if (movingView) dims.sort((a, b) => priority(a[0]) - priority(b[0]))
        for (const [n, half, high] of dims) {
          const x = n.x,
            y = n.y,
            r = n.radius
          const dx = half + r + 9,
            dy = high + r + (stacked ? 6 : 13),
            polarity = n.index < 0 ? -1 : 1
          const options = stacked
            ? [
                [polarity * dx, 0],
                [0, polarity * dy],
                [-polarity * dx, 0],
                [0, -polarity * dy]
              ]
            : [
                [0, polarity * dy],
                [0, -polarity * dy],
                [dx, 0],
                [-dx, 0],
                [dx * 0.75, dy * 0.8],
                [-dx * 0.75, dy * 0.8],
                [dx * 0.75, -dy * 0.8],
                [-dx * 0.75, -dy * 0.8]
              ]
          let best = 1e9,
            left = 0,
            top = 0
          for (const [i, [u, v]] of options.entries()) {
            let px = M.clamp(x + u, half + 7, safeWidth - half),
              py = M.clamp(y + v, high + 5, height - high - 5)
            let cost = i * 3 + Math.hypot(px - u - x, py - v - y) * 0.3
            for (const item of available) {
              const ax = Math.max(0, Math.abs(item.x - px) - half),
                ay = Math.max(0, Math.abs(item.y - py) - high)
              cost += Math.max(0, item.radius + 4 - Math.hypot(ax, ay)) * 4
            }
            for (const [a, b, s, h] of space) {
              const ox = s + half + 5 - Math.abs(px - a),
                oy = h + high + 5 - Math.abs(py - b)
              if (ox > 0 && oy > 0) cost += 50 + Math.min(ox, oy) * 12
            }
            if (cost < best) {
              best = cost
              left = px
              top = py
            }
            if (cost === 0) break
          }
          if (stacked && best > 45 && !n.lit && n.index >= 0) {
            n.pin.style.visibility = 'hidden'
            continue
          }
          n.pin.style.visibility = ''
          space.push([left, top, half, high])
          n.pin.style.transform =
            'translate3d(' + (left - half).toFixed(1) + 'px,' + (top - high).toFixed(1) + 'px,0)'
        }
      }

      function draw(t) {
        const moving = !reduce()
        travel(t)
        const shift = arrival && arrival.from !== null && t - arrival.begin < 510
        const current = arrival ? (shift ? arrival.from : arrival.to) : active
        const highlight =
          arrival && !shift ? t - arrival.begin - (arrival.from !== null ? 510 : 0) : 1000
        for (const [i, o] of objects.entries()) {
          const n = o.n,
            root = n.index < 0
          const lit = stacked ? n.lit : !root && current === n.index && highlight > 430
          tint(
            o,
            n.locked
              ? 'faint'
              : root
                ? 'gold'
                : lit
                  ? 'jade'
                  : !stacked && active !== null && i !== hovered
                    ? 'faint'
                    : 'blue'
          )
          if (moving && !stacked) {
            for (const { mesh, speed } of o.spin) mesh.rotation.y = clock * speed + i * 0.53
            o.g.position.y = o.base.y + 0.042 * Math.sin(clock * 0.86 + i)
          } else o.g.position.y = o.base.y
          const kick = lit && moving ? Math.max(0, 1 - Math.abs(highlight - 586) / 160) * 0.136 : 0
          const target = 1 + (hovered === i && !n.locked ? 0.078 : 0) + (lit ? 0.098 : 0) + kick
          o.mag = moving ? M.lerp(o.mag, target, 0.24) : target
          o.g.scale.setScalar(o.r * o.mag)

          clip.copy(o.g.position).project(camera)
          const x = (1 + clip.x) * 0.5 * width,
            y = (1 - clip.y) * 0.5 * height
          const r =
            (o.r * o.mag * height) /
            (Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(o.g.position) * 2)
          n.x = x
          n.y = y
          n.radius = r
          n.pin.hidden = clip.z > 1 || clip.z < 0 || x < 0 || x > width || y < 0 || y > height
        }
        placePins()
        for (const [i, e] of wires.entries()) {
          const lit = stacked ? (e.fromRoot ? e.n.lit : !e.n.locked) : e.n.index === current
          const hot = info[hovered] === e.n
          let f = 1
          if (lit && arrival && !stacked)
            f = shift ? 1 - smooth((t - arrival.begin) / 510) : smooth(highlight / 725)
          e.ink.color.set(lit ? 0xe07639 : hot ? 0xc49736 : 0x53928d)
          e.ink.opacity = lit
            ? 0.84
            : e.n.locked
              ? 0.13
              : hot
                ? 0.91
                : active !== null && !stacked
                  ? 0.39
                  : 0.73

          e.tube.geometry.setDrawRange(
            0,
            Math.floor((e.tube.geometry.index.count / 42) * (lit ? f : 1)) * 42
          )
          if (lit && f < 1) {
            if (!e.base) {
              e.base = new T.Mesh(
                e.tube.geometry.clone(),
                new T.MeshBasicMaterial({ color: 0x759a91, transparent: true, opacity: 0.55 })
              )
              e.base.geometry.setDrawRange(0, Infinity)
              branchGroup.add(e.base)
            }
            e.base.visible = true
          } else if (e.base) e.base.visible = false
        }
        renderer.render(scene, camera)
      }
      function paint(t, force = false) {
        if (disposed || !host.isConnected || !onScreen() || !objects.length) return
        const motion = !reduce(),
          delta = t - last
        if (!force && !want && delta < (arrival ? 15 : software ? 62 : 31)) return
        const moved = controls.update()
        if (force || want || moved || motion) {
          if (motion) clock += Math.min(0.066, delta * 0.001)
          last = t
          want = false
          try {
            draw(t)
          } catch {
            fallback()
          }
        }
      }
      function tick(t) {
        raf = 0
        if (disposed || !host.isConnected || !onScreen()) return
        paint(t)
        wake()
      }
      function wake() {
        if (!raf && !disposed && onScreen()) raf = requestAnimationFrame(tick)
      }
      function pointerAt(e) {
        const rect = canvas.getBoundingClientRect()
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
        pointer.y = 1 - ((e.clientY - rect.top) / rect.height) * 2
        ray.setFromCamera(pointer, camera)
        return ray.intersectObjects(targets, false)[0]?.object.userData.id ?? -1
      }
      canvas.addEventListener('pointerdown', (e) => {
        down = { x: e.clientX, y: e.clientY, id: e.pointerId }
        hover(-1)
      })
      canvas.addEventListener('pointermove', (e) => {
        if (!down && e.pointerType !== 'touch') {
          hover(pointerAt(e))
          want = true
        }
      })
      canvas.addEventListener('pointerup', (e) => {
        if (
          down &&
          e.button === 0 &&
          down.id === e.pointerId &&
          Math.hypot(e.clientX - down.x, e.clientY - down.y) < 7
        )
          showChoice(pointerAt(e))
        down = null
      })
      canvas.addEventListener('pointercancel', () => {
        down = null
        hover(-1)
      })
      canvas.addEventListener('pointerleave', () => hover(-1))
      controls.addEventListener('change', () => {
        want = true
        wake()
      })
      function destroy() {
        if (disposed) return
        disposed = true
        cancelAnimationFrame(raf)
        clear()
        controls.dispose()
        for (const resource of [
          pearl,
          facet,
          hoop,
          bezel,
          pointerArc,
          dial,
          hitMat,
          pulse.material
        ])
          resource.dispose()

        renderer.dispose()
      }
      return { arrange, resize, flow, animate: wake, wake, destroy, reset }
    }
    return {
      mount: mountHere,
      select,
      detach: dismount,
      wake: () => engine?.wake(),
      point: (j) => {
        if (!mapMode()) hover(j < 0 ? -1 : j + 1, false)
      },
      get mapped() {
        return mapMode()
      }
    }
  })()

  function modal(title, content, wide = false) {
    if (signal && !dialog.open) {
      signal.abort()
      signal = undefined
    }
    if (!dialog.open) backFocus = root.activeElement
    if (dialog.open && sky.mapped) {
      if ($('stage')) sky.mount($('stage'))
      else sky.detach()
    }
    dialog.className = wide ? 'wide' : ''
    dialog.innerHTML = `<div class="modal-head"><h2 id="dialog-title">${esc(title)}</h2>${btn('close', icon('close'), 'square', '关闭')}</div><div class="modal-body">${content}</div>`
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = 0
  }
  function closeModal() {
    signal?.abort()
    signal = undefined
    if (!dialog.open) return
    dialog.close()
    if (sky.mapped) {
      if ($('stage')) sky.mount($('stage'))
      else sky.detach()
    }
    sky.wake()
    if (backFocus?.isConnected) backFocus.focus({ preventScroll: true })
  }
  function mount(d, reset = false) {
    closeModal()
    sky.detach()
    doc = d
    parts = d.sentences
    if (reset || !memory.has(d)) memory.set(d, parts.map(makeRow))
    rows = memory.get(d)
    initial = examDraft && examText(textOf(doc)) === examText(incoming) ? examDraft : firstDraft(doc)
    comparison = reset ? null : read(storageKey(doc) + ':comparison')
    logged = reset ? {} : read(storageKey(doc) + ':log') || {}
    if (reset) {
      persist()
      cache(storageKey(doc) + ':comparison', null)
      cache(storageKey(doc) + ':log', logged)
    }
    cache(lastKey, storageKey(doc))

    cursor = rows.findIndex((r) => r.accepted === null)
    if (cursor < 0) cursor = rows.length - 1
    cover()
  }
  function original(highlight = false, inside = false) {
    return `<div class="origin-top"><span class="source">${icon('record')}${esc(source(doc))}</span>${doc.id ? btn('proof', '核对原卷', 'small') : ''}</div>
 <div class="title-row"><h2>${esc(doc.title)}</h2><span class="count">共 ${parts.length} 句</span></div>
 <p class="original"${inside ? '' : ' id="original"'}>${parts.map((s, i) => `<span${highlight && i === cursor ? ' class="hl"' : ''}>${esc(s.zh)}</span>`).join('')}</p>`
  }
  function chapters(filter = book) {
    const list = corpus.map((d, i) => ({ d, i })).filter(({ d }) => d.book === filter)
    const choices = list
      .map(({ d, i }) => {
        const done = memory.get(d)?.filter((r) => r.accepted !== null).length
        const active = doc === d
        return btn(
          'chapter-' + i,
          `<span><b>${esc(d.title)}</b><small>${source(d)}</small></span><span class="aside">${active ? '当前篇目' : done ? '已练 ' + done + ' / ' + d.sentences.length : d.sentences.length + ' 句'}</span>`,
          'chapter' + (active ? ' current' : '')
        )
      })
      .join('')

    modal(
      grade(filter) + '翻译篇目',

      `<div class="chapter-list">${choices}</div>`
    )
  }
  function proof() {
    if (!doc.id) return
    modal(
      source(doc),
      `<div class="evidence"><p>翻译部分 · PDF 第 ${doc.page} 页</p>
 <div class="scan"><img src="${import.meta.env.BASE_URL}translation-scans/${doc.id}.png" alt="${esc(source(doc))}的翻译题原卷截图"></div>
 <div class="btns">${btn('zoom', '放大原卷', 'small')}${btn('original', '查看文字版', 'small')}</div>
 <p class="note">${esc(doc.file)}</p><p class="note">英文译法和表达提示为教学参考，非官方答案。</p></div>`,
      true
    )
  }
  function mark(s) {
    const k = s.zh.indexOf(s.focus)
    if (k < 0) return esc(s.zh)
    return (
      esc(s.zh.slice(0, k)) +
      '<mark>' +
      esc(s.focus) +
      '</mark>' +
      esc(s.zh.slice(k + s.focus.length))
    )
  }
  // Exam transcriptions can differ from the notebook only in quotation marks or punctuation.
  function examText(text) {
    return compact(text).replace(/[“”"‘’'。,]/gu, '')
  }
  function paperFor(text) {
    const value = compact(text)
    const exact = corpus.find((d) => d.book === book && compact(textOf(d)) === value)
    if (exact || !examDraft || text !== incoming) return exact
    return corpus.find((d) => d.book === book && examText(textOf(d)) === examText(value))
  }
  function custom(value = '') {
    modal(
      '用自己的原文练习',
      `<form id="create">
 <label for="input">粘贴 2 至 8 句中文，最多 550 字。</label>
 <textarea id="input" required rows="7" maxlength="550" placeholder="用句号、问号或叹号分句">${esc(value)}</textarea>
 <p class="note">未匹配本级别内置真题的原文将发送至文本模型。</p>
 <div class="btns"><button id="generate" class="primary" type="submit">生成三档表达</button>${btn('close', '取消')}</div>
 <p id="form-error" role="status"></p></form>`
    )
  }
  function modelSetup(area) {
    const action = btn('models', '打开模型配置', 'secondary')

    area.innerHTML = `<span>请先配置主文本模型。内置真题和语法自查可继续使用。</span> ${action}`
  }
  async function generate() {
    const input = $('input')
    if (signal || !input) return
    const value = input.value.trim(),
      note = $('form-error'),
      b = $('generate')
    const existing = paperFor(value)
    if (existing) {
      mount(existing)
      return
    }
    const clean = value
      .split(/[。！？]+[”’」』"']*/u)
      .map((s) => s.trim())
      .filter(Boolean)
    if (clean.length < 2 || clean.length > 8 || clean.some((s) => !/[\u3400-\u9fff]/.test(s))) {
      note.textContent = '请用句号、问号或叹号分隔 2 至 8 句中文。'
      return
    }
    const request = new AbortController()
    signal = request
    const timeout = setTimeout(() => request.abort(), 105000)
    note.textContent = '正在为每句话准备三档词汇和语法提示…'
    input.readOnly = true
    b.disabled = true
    try {
      const response = await fetch('/api/translation-paths/paragraph', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: value }),
        signal: request.signal
      })
      const data = await response.json()
      if (signal !== request) return
      if (response.status === 503) {
        modelSetup(note)
        return
      }
      if (!response.ok) {
        note.textContent =
          typeof data.detail === 'string' ? data.detail : '生成未完成，请确认文本模型和原文。'
        return
      }
      if (
        typeof data.title !== 'string' ||
        !Array.isArray(data.sentences) ||
        data.sentences.length !== clean.length ||
        data.sentences
          .map((s) => s.zh)
          .join('')
          .replace(/\s/g, '') !== value.replace(/\s/g, '') ||
        !data.sentences.every(
          (s) =>
            s.focus &&
            s.zh.includes(s.focus) &&
            s.options.length === 3 &&
            s.options.every(
              (o) =>
                typeof o.method === 'string' &&
                o.en &&
                o.reason &&
                o.grammar &&
                o.hint &&
                o.idea &&
                Array.isArray(o.aliases)
            )
        )
      )
        throw new Error()
      const d = { book, title: data.title, sentences: data.sentences, topicId: topicFor(value) }
      corpus.push(d)
      cache(storageKey(d) + ':doc', d)
      signal = undefined
      mount(d)
    } catch {
      if (request === signal) note.textContent = '没有收到完整的思路和译法，请稍后重试或选择真题。'
    } finally {
      if (signal === request) signal = undefined
      clearTimeout(timeout)
      input.readOnly = false
      b.disabled = false
    }
  }
  async function copy() {
    if (complete() !== parts.length || !$('translation')) return
    const text = combined()
    try {
      await navigator.clipboard.writeText(text)
      toast('已复制英文全文')
    } catch {
      if (!$('translation')) return
      const sel = getSelection(),
        range = document.createRange()
      range.selectNodeContents($('translation'))
      sel.removeAllRanges()
      sel.addRange(range)
      toast('已选中英文全文，请使用复制命令。')
    }
  }

  const mineLine = (r) => (r.useDraft ? r.committed : '')
  const lineAt = (i) =>
    rows[i].accepted === null ? '' : mineLine(rows[i]) || resultOf(parts[i], i).en
  const grammarTotal = () => rows.filter((r) => r.accepted !== null && r.checked).length
  const progressTag = () => `语法自查 ${grammarTotal()}/${parts.length}`
  const glyph = (k) => `<span class="index">${k}</span>`
  function heading() {
    const papers = corpus.filter((p) => p.book === book && p.id)
    const finished = papers.filter((p) => memory.get(p)?.every((r) => r.accepted !== null)).length
    $('topic-label').innerHTML =
      icon('tree') +
      (view === 'practice'
        ? '<b>' + esc(doc.title) + '</b><small>' + esc(source(doc)) + '</small>'
        : '<b>' +
          grade(book) +
          '翻译</b><small>已完成 ' +
          finished +
          ' / ' +
          papers.length +
          ' 篇真题</small>')

    $('tools').innerHTML =
      btn('chapters', icon('record') + '切换篇目') +
      btn('custom', icon('edit') + '粘贴原文') +
      (view === 'cover'
        ? ''
        : btn('original', '看原文') +
          btn('grammar', icon('checkbook') + progressTag(), 'grammar-link')) +
      (view === 'cover' && complete() ? btn('map', icon('tree') + '我的路径', 'quiet') : '')
  }
  function cover() {
    view = 'cover'
    heading()
    const done = complete(),
      i = Math.min(done, parts.length - 1)
    cursor = i
    const title =
      done === parts.length ? '查看完成的全文' : done ? '继续第 ' + (i + 1) + ' 句' : '开始第 1 句'
    node.innerHTML = `<div class="landing">
 <article class="paper" id="paper">${original()}
 <footer>${doc.id ? '中文为真题原文，英文译法供学习参考。' : '中文由你提供，英文译法由文本模型生成。'}</footer>
 <section id="intro"><div class="btns">${btn('begin', title, 'primary large')}${done ? btn('reset', '重新练习') : ''}</div></section>
 ${firstPanel(true)}
 <p class="note" id="translation-method" hidden></p>
 </article>
 <aside class="front"><div id="stage"></div><div class="intro-copy"><h3>${done === parts.length ? '每句都选好了表达' : `“${esc(parts[i].focus)}”会用英语写吗？`}</h3>
 ${done === parts.length ? `<p>已完成 ${done} 句，${grammarTotal()} 句已自查语法。</p>` : ''}</div></aside>
 </div>`
    goTop()
    material.value = initial?.answer
      ? { zh: textOf(doc), focus: parts.map(s => s.focus), answer: initial.answer, changes: initial.feedback?.changes }
      : undefined
    sky.mount($('stage'), 'cover')
  }
  function progress() {
    return `<div class="path-head"><span class="steps-label">已完成 ${complete()} / ${parts.length} 句</span>
 <div class="steps" aria-label="按句练习">${parts.map((s, i) => `<button type="button" class="step ${rows[i].accepted !== null ? 'done' : ''}" aria-label="第 ${i + 1} 句${rows[i].accepted === null ? '' : '，已确认'}" data-act="jump-${i}" ${i === cursor ? 'aria-current="step"' : ''} ${i > complete() ? 'disabled' : ''}>${i + 1}</button>`).join('')}</div></div>`
  }
  function practice(i, scroll = true) {
    if (!Number.isInteger(i) || i < 0 || i >= parts.length || i > complete()) return
    closeModal()
    cursor = i
    view = 'practice'
    heading()
    const s = parts[i]
    assist()
    node.innerHTML = `<div class="study">${progress()}
 <section class="source-sentence">
 <b class="number">${code(i + 1)}</b><p>${mark(s)}</p>
 </section>
 <p class="note" id="translation-method" hidden></p>
 ${focusPanel(i)}${firstPanel()}
 <div class="layout">
 <div class="sky-slot"><div id="stage"></div>
 <div class="source-foot"><span>${i + 1} / ${parts.length} 句</span>${i > 0 ? btn('jump-' + (i - 1), '上句 · ' + esc(parts[i - 1].options[rows[i - 1].accepted].method), 'small') : ''}${complete() === parts.length ? btn('finish', '看全文', 'small') : btn('map', '我的路径', 'small')}</div></div>
 <section id="bench" aria-label="试译与语法自查"></section>
 </div></div>`
    sky.mount($('stage'))
    workbench(false)
    if (scroll) goTop()
  }
  const responses = ['不会写，用熟词解释', '会常用说法', '能想到更精准的词']
  function promptWord(s, r) {
    return `<div class="question">
 <h2 id="ask">“<strong>${esc(s.focus)}</strong>”会用英语写吗？</h2>
 <form id="try-word"><input autocomplete="off" autocapitalize="off" spellcheck="false" lang="en" maxlength="250" aria-label="试写目标词或短语" id="word" placeholder="英文词或短语" value="${esc(r.word)}"><button type="submit" class="primary">核对用词</button></form>
 <p id="word-result" role="status" hidden></p>
 <div class="choices">${s.options.map((o, i) => `<button type="button" class="route-choice" data-route="${i}" data-act="branch-${i}">${glyph(letters[i])}<span><span class="route-title"><b>${esc(o.method)}</b><span>${responses[i]}</span></span><span class="route-desc">${esc(o.idea)}</span></span></button>`).join('')}</div>
 <div class="grammar-hint">${icon('checkbook')}<span>写完记得检查主谓一致、时态和句子结构。</span></div>
 </div>`
  }
  function wordKey(text) {
    return (
      text
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .match(/[a-z]+(?:[-'][a-z]+)*/g) || []
    ).join(' ')
  }
  function roots(text) {
    return wordKey(text)
      .replace(/^(?:have|has|had|are|is|was|were|be|a|the|an) /, '')
      .replace(
        /\b(became|become|gained|started|taken|taking|growing|grows|gained|grown|quietly|gradually|now|has|have|emerged|emerges|made|begun|began|been)\b/g,
        (v) =>
          ({
            became: 'become',
            gained: 'gain',
            started: 'start',
            taken: 'take',
            taking: 'take',
            growing: 'grow',
            grows: 'grow',
            grown: 'grow',
            emerged: 'emerge',
            emerges: 'emerge',
            made: 'make',
            begun: 'begin',
            began: 'begin',
            become: 'become'
          })[v] || ''
      )
      .replace(/\s+/g, ' ')
      .trim()
  }
  function checkWord() {
    const s = parts[cursor],
      r = step(),
      raw = $('word').value.trim(),
      w = wordKey(raw)
    const note = $('word-result')
    if (!w) {
      note.hidden = false
      note.textContent = '请输入英文词或短语。'
      $('word').focus()
      return
    }
    const hit = s.options.map((o) =>
      [o.hint, ...o.aliases].some(
        (a) =>
          wordKey(a) === w ||
          (!!roots(a) && roots(a) === roots(w) && w.split(' ').length <= a.split(' ').length + 1)
      )
    )
    if (hit.filter(Boolean).length === 1) {
      choose(hit.indexOf(true), true)
    } else {
      note.hidden = false
      note.textContent = '本篇词表没有直接匹配，你的写法也可能成立。'
    }
  }
  function choose(j, matched = false) {
    if (view !== 'practice' || ![0, 1, 2].includes(j)) return
    const r = step()
    assist()
    r.chosen = j
    r.prefer = !!r.drafts[j].trim()
    persist()
    sky.select(j)
    workbench(true, matched)
  }
  function changeChoice() {
    const r = step()
    r.chosen = null
    persist()
    sky.select(null)
    workbench(true)
  }
  function grammarNote(o) {
    return `<div class="grammar-tip"><div>${icon('checkbook')}<strong>本句语法检查</strong></div><p>${esc(o.grammar)}</p></div>`
  }
  function phrase(o) {
    const j = o.en.indexOf(o.hint)
    if (j < 0) return esc(o.en)
    return (
      esc(o.en.slice(0, j)) +
      '<mark>' +
      esc(o.hint) +
      '</mark>' +
      esc(o.en.slice(j + o.hint.length))
    )
  }
  function draftBox(o, r, j) {
    return `<div class="drafts"><label for="draft">把“${esc(parts[cursor].focus)}”放进整句试试</label>
 <textarea id="draft" rows="3" lang="en" spellcheck="true" maxlength="1600" placeholder="写下你的英文句子">${esc(r.drafts[j])}</textarea></div>
 ${grammarNote(o)}
 <div class="btns">${btn('reveal', r.drafts[j].trim() ? '核对试译' : '看整句参考', 'primary')}${j > 0 ? btn('lower', '降一级，用' + (j === 2 ? '常用词' : '熟词解释'), 'secondary') : btn('branch-1', '试试普通表达')}</div>`
  }
  function workbench(shift = true, matched = false) {
    const el = $('bench')
    if (!el) return
    const s = parts[cursor],
      r = step(),
      j = r.chosen,
      o = s.options[j]
    if (!o) el.innerHTML = promptWord(s, r)
    else {
      el.innerHTML = `<div class="selected">
   <div class="row"><h3>${glyph(letters[j])}${esc(o.method)}</h3>${btn('other', '重新选词', 'small')}</div>
   ${matched ? `<p class="match">你的用词 <b lang="en">${esc(r.word.trim())}</b> 接近这一档，注意按主语和时态调整。</p>` : ''}
   <div class="lexical"><h2 lang="en">${esc(o.hint)}</h2><p>${esc(o.reason)}</p></div>
   ${r.reveal[j] ? review(o, r, j) : draftBox(o, r, j)}</div>`
    }
    material.value = { zh: s.zh, focus: [s.focus], answer: o && r.reveal[j] ? r.drafts[j] : '' }
    if (shift) {
      if (!reduce())
        el.firstElementChild.animate(
          [
            { opacity: 0.52, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'none' }
          ],
          { duration: 260, easing: 'ease-out' }
        )
      el.setAttribute('tabindex', '-1')
      el.focus({ preventScroll: true })
      if (matchMedia('(max-width: 900px)').matches || el.getBoundingClientRect().top < 0) {
        const target =
          matchMedia('(max-width: 900px)').matches &&
          r.chosen !== null &&
          !r.reveal[r.chosen] &&
          innerHeight > 595
            ? $('stage')
            : el
        target.scrollIntoView({ behavior: reduce() ? 'instant' : 'smooth', block: 'start' })
      }
    }
  }

  function checks(text) {
    const t = text.trim(),
      tips = []
    if (!t) return tips
    if (!/[A-Za-z]/.test(t)) return ['试译里还没有英文单词。']
    if (/^[a-z]/.test(t)) tips.push('检查句首字母是否需要大写。')
    if (!/[.!?][”’"')]*$/.test(t)) tips.push('检查句末是否缺少英文标点。')
    if (/[，。；：！？]/.test(t)) tips.push('有中文标点，请检查是否需要改成英文标点。')
    const rules = [
      [/\b(?:they|we|you)\s+(?:is|has|does)\b/i, '检查主谓一致，通常应使用 are、have 或 do。'],
      [
        /^(?:(?:the|these|those|some|many|more and more|most|young|older|Chinese|city) ){0,3}(?:people|students|cities|visitors|walks)\s+(?:is|has|does)\b/i,
        '复数主语后通常用 are、have 或 do。'
      ],
      [
        /\b(?:he|she|it)\s+(?:are|have|do|go|seem|live|become|play|write|need|like|say|think|help|want|visit|take|make|give)\b/i,
        '一般现在时中，主语是第三人称单数时，注意谓语动词的形式。'
      ],
      [/^(?:China|tourism)\s+(?:are|have|do)\b/i, '单数主语后通常用 is、has 或 does。'],
      [/\bI\s+(?:is|has|does|are)\b/, '主语是 I 时，检查是否应改用 am、have 或 do。'],
      [
        /\b(?:has|have|had)\s+(?:\w+ly\s+)?(?:became|began|took|went|grew|saw|gave|wrote|did|was|were)\b/i,
        '完成时需要过去分词，例如 have become 或 have grown。'
      ],
      [
        /\b(?:can|could|must|should|would|will)\s+(?:to|takes|helps|makes|improves|is|are|has|becomes|grows)\b/i,
        '情态动词后通常接动词原形。'
      ],
      [/\b(the|a|an|to|of|in|and|from|on|at|with|is|are)\s+\1\b/i, '检查这个词是否重复。']
    ]
    for (const [re, tip] of rules) {
      const found = t.match(re)
      if (found) tips.push('“' + found[0] + '”' + tip)
    }
    return tips
  }
  function proofread(text) {
    const problems = checks(text)
    return problems.length
      ? `<ul class="flags">${problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
      : ''
  }
  function review(o, r, j) {
    const mine = r.drafts[j].trim(),
      own = mine && r.prefer
    const confirmed = (own ? mine : o.en) === lineAt(cursor) && j === r.accepted && r.checked
    const target = cursor < parts.length - 1 ? '确认，练第 ' + (cursor + 2) + ' 句' : '确认，读全文'
    return `<div class="review">
 ${mine ? `<label class="version"><input type="radio" name="use" value="mine" ${own ? 'checked' : ''}><span><b>用我的试译</b><span lang="en">${esc(mine)}</span></span></label>${proofread(mine)}` : ''}
 <label class="version">${mine ? `<input type="radio" name="use" value="ref" ${own ? '' : 'checked'}>` : ''}<span><b>${mine ? '用参考译文' : '整句参考'}</b><span lang="en">${phrase(o)}</span></span></label>
 ${grammarNote(o)}
 <label class="verification"><input type="checkbox" id="verified" ${confirmed ? 'checked' : ''}>我已检查这句的语法</label>
 <div class="btns">${btn('accept', target, 'primary')}${btn('rewrite', mine ? '修改试译' : '自己写一句')}${j > 0 ? btn('lower', '降一级') : ''}</div>
 </div>`
  }
  function reveal() {
    const r = step(),
      j = r.chosen
    if (j === null) return
    const mine = r.drafts[j].trim()
    if (mine && !/[A-Za-z]/.test(mine)) {
      toast('请写下英文试译，或清空后查看参考。')
      return
    }
    if (r.referenceFirst === undefined) r.referenceFirst = !mine
    r.reveal[j] = true
    r.prefer = !!mine
    persist()
    workbench(true)
    const b = root.querySelector('.review')
    if (
      b.getBoundingClientRect().bottom > innerHeight &&
      b.getBoundingClientRect().height < innerHeight - 45
    )
      b.scrollIntoView({ behavior: reduce() ? 'instant' : 'smooth', block: 'nearest' })
  }
  function rewrite() {
    const r = step()
    r.reveal[r.chosen] = false
    persist()
    workbench(false)
    $('draft').focus()
  }
  function accept() {
    const r = step(),
      j = r.chosen
    if (j === null || !r.reveal[j] || !$('verified')) return
    r.useDraft = !!(r.drafts[j].trim() && r.prefer)
    r.committed = r.useDraft ? r.drafts[j].trim() : ''
    r.accepted = j
    r.checked = $('verified').checked
    persist()
    if (complete() === parts.length && !logged.done) {
      logged.done = true
      cache(storageKey(doc) + ':log', logged)
      record('complete', 'finish')
    }
    if (cursor === parts.length - 1) finish()
    else practice(cursor + 1)
  }
  function map() {
    const body = parts
      .map((s, i) => {
        const r = rows[i],
          j = r.accepted ?? r.chosen,
          o = s.options[j]
        return `<div class="map-line ${i === cursor ? 'current' : ''}">
  <div class="row"><b>第 ${i + 1} 句 · ${esc(s.focus)}</b>${i <= complete() ? btn('jump-' + i, r.accepted === null ? '去练习' : '再练', 'small') : '<span class="muted">待练</span>'}</div>
  <p>${mark(s)}</p>
  ${o ? `<p class="path-answer">${esc(o.method)} · <span lang="en">${esc(o.hint)}</span></p><small>${r.accepted === null ? '尚未确认' : r.checked ? '语法已自查' : '记得检查语法'}</small>` : ''}</div>`
      })
      .join('')
    modal(
      '我的翻译路径',
      `<div class="whole-tree"><div><div id="sky-map"></div>
 <div class="legend"><span>A 降级</span><span>B 普通</span><span>C 高级精准</span></div></div><div class="map-list">${body}</div></div>`,
      true
    )
    dialog.classList.add('map-dialog')
    sky.mount($('sky-map'), 'map')
  }
  function grammar() {
    const done = complete()
    const items = parts
      .map((s, i) => {
        const r = rows[i],
          k = r.accepted,
          o = s.options[k],
          draft = lineAt(i)
        if (!o)
          return i === done
            ? `<section class="check-item"><div class="row"><b>第 ${i + 1} 句 · ${esc(s.focus)}</b>${btn('jump-' + i, '继续练习', 'small')}</div><p>检查主语和谓语是否一致，时态是否符合上下文。</p></section>`
            : ''
        return `<section class="check-item">
  <div class="row"><b>第 ${i + 1} 句 · ${esc(s.focus)}</b>${btn('jump-' + i, '重看本句', 'small')}</div>
  <p lang="en">${esc(draft)}</p>${r.useDraft ? proofread(draft) : ''}
  <p class="checkpoint">${esc(o.grammar)}</p>
  <label class="verification"><input type="checkbox" data-check="${i}" ${r.checked ? 'checked' : ''}>我已检查第 ${i + 1} 句</label>
  </section>`
      })
      .join('')
    modal(
      progressTag(),
      `<p class="note">核对主语、时态和句式是否与原意一致。</p>
 ${
   done
     ? `<div class="ai-check"><div class="row"><b>AI 语法复核</b>${btn('audit', '复核已确认的译文', 'primary')}</div>
 <p class="note">仅将已确认的英文译文发送至主文本模型。</p>
 <div id="issues" role="status"></div></div>`
     : ''
 }<div class="check-list">${items}</div>
 <div class="btns">${btn('close', '回到练习', 'primary')}${done === parts.length ? btn('finish', '看全文') : ''}</div>`,
      true
    )
  }
  async function audit() {
    if (signal || !complete() || !$('issues')) return
    const report = $('issues'),
      button = dialog.querySelector('[data-act=audit]')
    const lines = parts.map((s, i) => lineAt(i))
    if (lines.some((line) => line.length > 1600)) {
      report.textContent = '有句子超过 1600 个字符，请精简后再复核。'
      return
    }
    const request = new AbortController()
    signal = request
    const timeout = setTimeout(() => request.abort(), 105000)
    button.disabled = true
    report.textContent = '正在逐句复核语法…'
    try {
      const response = await fetch('/api/translation-paths/grammar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines }),
        signal: request.signal
      })
      const data = await response.json()
      if (request !== signal) return
      if (response.status === 503) {
        modelSetup(report)
        return
      }
      if (!response.ok) {
        report.textContent =
          typeof data.detail === 'string' ? data.detail : '复核暂时不可用，请检查主文本模型配置。'
        return
      }
      if (!Array.isArray(data.issues)) throw Error()
      record('review', 'grammar', {
        issues: data.issues.filter((o) => rows[o.index]?.useDraft).length
      })
      report.innerHTML = data.issues.length
        ? data.issues
            .map(
              (o) =>
                `<div class="issue"><div class="row"><b>第 ${o.index + 1} 句</b>${btn('jump-' + o.index, '回去修改', 'small')}</div><p>原文 <span lang="en">${esc(o.quote)}</span></p><p>建议 <strong lang="en">${esc(o.fix)}</strong></p><p>${esc(o.reason)}</p></div>`
            )
            .join('')
        : '本次复核没有发现明确的语法问题。读完全文后，再检查上下文衔接。'
    } catch {
      if (signal === request) report.textContent = '暂时未收到复核结果，仍可按下方提示自查。'
    } finally {
      clearTimeout(timeout)
      if (signal === request) signal = undefined
      button.disabled = false
    }
  }
  function finish() {
    if (complete() !== parts.length) return
    closeModal()
    sky.detach()
    view = 'finish'
    heading()
    const own = rows.filter((r) => r.useDraft).length
    const i = rows.findIndex(r => r.useDraft && r.committed)
    material.value = i >= 0
      ? { zh: parts[i].zh, focus: [parts[i].focus], answer: rows[i].committed }
      : undefined
    node.innerHTML = `<article class="paper final"><div class="origin-top"><span class="source">${esc(source(doc))}</span>${btn('map', icon('tree') + '按句回看')}</div>
 <h2>${esc(doc.title)} · 全文译稿</h2>
 <p class="note">共 ${parts.length} 句，采用了 ${own} 句自己的试译和 ${parts.length - own} 句参考译文。</p>
 <p id="translation" lang="en">${esc(combined())}</p>
 <p class="note" id="translation-method" hidden></p>
 ${resultBox()}
 <div class="finish-check"><div><h3 id="final-progress">${progressTag()}</h3><p>通读全文，检查主谓、时态、代词指向和前后衔接。</p></div>${btn('grammar', '逐句检查语法', 'primary')}</div>
 <div class="btns">${btn('copy', icon('copy') + '复制译稿')}${btn('chapters', '切换篇目')}${btn('reset', '重新练习')}</div></article>`
    goTop()
  }

  function act(command) {
    const [key, arg] = command.split('-'),
      i = Number(arg)
    switch (key) {
      case 'begin':
        if (complete() === parts.length) finish()
        else practice(complete())
        break
      case 'chapters':
        chapters()
        break
      case 'chapter':
        if (doc === corpus[i]) closeModal()
        else if (corpus[i]) mount(corpus[i])
        break
      case 'filter':
        chapters(arg)
        break
      case 'original':
        modal('中文原文', original(view === 'practice', true), true)
        break
      case 'proof':
        proof()
        break
      case 'zoom': {
        const el = dialog.querySelector('.scan')
        const big = el.classList.toggle('big')
        dialog.querySelector('[data-act=zoom]').textContent = big ? '适应宽度' : '放大原卷'
        break
      }
      case 'map':
        map()
        break
      case 'branch':
        choose(i)
        break

      case 'reveal':
        reveal()
        break
      case 'other':
        changeChoice()
        break
      case 'lower':
        if (step().chosen > 0) choose(step().chosen - 1)
        break
      case 'rewrite':
        rewrite()
        break
      case 'grammar':
        grammar()
        break
      case 'compare':
        compare()
        break
      case 'audit':
        audit()
        break
      case 'models':
        showSettings()

        break
      case 'accept':
        accept()
        break
      case 'jump':
        if (i !== cursor || view !== 'practice') practice(i)
        else closeModal()
        break
      case 'finish':
        finish()
        break
      case 'custom':
        custom()
        break
      case 'copy':
        copy()
        break
      case 'reset':
        modal(
          '重新练习本篇',
          `<p>重新开始会清除本篇的试译和选路记录。</p><div class="btns">${btn('clear', '重新开始', 'primary')}${btn('close', '保留记录')}</div>`
        )
        break
      case 'clear':
        mount(doc, true)
        break
      case 'close':
        closeModal()
        break
    }
  }
  root.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-act]')
    if (button && !button.disabled) act(button.dataset.act)
    if (e.target === dialog) {
      const box = dialog.getBoundingClientRect()
      if (
        e.clientX < box.left ||
        e.clientX > box.right ||
        e.clientY < box.top ||
        e.clientY > box.bottom
      )
        closeModal()
    }
  })
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault()
    closeModal()
  })

  root.addEventListener('input', (e) => {
    const t = e.target
    if (t.id === 'draft') {
      const r = step()
      r.drafts[r.chosen] = t.value
      root.querySelector('[data-act=reveal]').textContent = t.value.trim()
        ? '核对试译'
        : '看整句参考'
      persist()
    }
    if (t.id === 'word') {
      step().word = t.value
      $('word-result').hidden = true
      persist()
    }
  })
  root.addEventListener('change', (e) => {
    const t = e.target
    if (t.name === 'use') {
      step().prefer = t.value === 'mine'
      $('verified').checked = false
      persist()
    }
    if (t.dataset.check !== undefined) {
      rows[+t.dataset.check].checked = t.checked
      persist()
      heading()
      $('dialog-title').textContent = progressTag()
      if ($('final-progress')) $('final-progress').textContent = progressTag()
    }
  })
  root.addEventListener('submit', (e) => {
    e.preventDefault()
    if (e.target.id === 'create') generate()
    if (e.target.id === 'try-word') checkWord()
  })
  root.addEventListener('pointerover', (e) => {
    const b = e.target.closest('.route-choice')
    if (b && e.pointerType !== 'touch') sky.point(+b.dataset.route)
  })
  root.addEventListener('pointerout', (e) => {
    const b = e.target.closest('.route-choice')
    if (b && !b.contains(e.relatedTarget)) sky.point(-1)
  })
  const requested = incoming && paperFor(incoming)
  const previous = read(lastKey)
  const recent = corpus.find((d) => d.book === book && storageKey(d) === previous)
  const first = requested || recent || corpus.find((d) => d.book === book)
  mount(first)
  if (incoming && !requested) custom(incoming)
  return () => {
    signal?.abort()
    signal = undefined
    clearTimeout(toastId)
    stopMethod()
    prefs.disconnect()
    life.abort()
    if (dialog.open) dialog.close()
    panel.remove()
  }
}
