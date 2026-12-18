import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

const angle = (32 * Math.PI) / 180
const sine = Math.sin(angle)
const cosine = Math.cos(angle)
const palette = {
  running: 0xffbf62,
  completed: 0x54ffe0,
  warning: 0xff9852,
  failed: 0xff616f,
  pending: 0x517580,
  skipped: 0x415057
}
const dormant = (s) => !s || s === 'pending' || s === 'skipped'
const compact = new T.Matrix4().set(
  0,
  -cosine * 1.43,
  sine * 1.43,
  0,
  0,
  1,
  0,
  0,
  1 / sine,
  cosine / sine,
  0,
  0,
  0,
  0,
  0,
  1
)

function illumination() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const ctx = c.getContext('2d')
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  for (const [r, a] of [
    [0, 1],
    [0.12, 0.79],
    [0.32, 0.44],
    [0.65, 0.095],
    [1, 0]
  ]) {
    gradient.addColorStop(r, 'rgba(255,255,255,' + a + ')')
  }
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  return new T.CanvasTexture(c)
}

function floor() {
  const mat = new T.ShaderMaterial({
    uniforms: { tint: { value: new T.Color(0x143749) } },
    vertexShader:
      'varying vec2 v;void main(){ v=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: [
      'uniform vec3 tint; varying vec2 v;',
      'void main(){',
      'vec2 q=v*.85;',
      'float dotField=length(fract(q+.5)-.5);',
      'float d=length(v*vec2(.074,.055));',
      'float studio=exp(-d*d*1.68);',
      'float k=1.-smoothstep(.002,.015+fwidth(dotField)*.6,dotField);',
      'vec3 base=vec3(.002,.006,.010)+tint*(.09+.76*studio);',
      'base+=k*vec3(.022,.047,.049)*(.13+studio);',
      'gl_FragColor=vec4(base,1.);',
      '#include <colorspace_fragment>',
      '}'
    ].join('\n')
  })
  const plane = new T.Mesh(new T.PlaneGeometry(360, 360), mat)
  plane.rotation.x = -Math.PI / 2
  plane.position.y = -0.65
  return plane
}

function optic(mesh, route) {
  const geo = mesh.geometry
  const positions = geo.getAttribute('position')
  const offsets = new Float32Array(positions.count)
  const p = new T.Vector3()
  for (let i = 0; i < positions.count; i++) {
    p.fromBufferAttribute(positions, i)
    let best = Infinity
    for (let j = 0; j < route.length; j++) {
      const d = p.distanceToSquared(route[j])
      if (d < best) {
        offsets[i] = j / (route.length - 1)
        best = d
      }
    }
  }
  geo.setAttribute('along', new T.BufferAttribute(offsets, 1))
  const uniform = {
    fill: { value: 0 },
    color: { value: new T.Color(0x4c7279) },
    base: { value: new T.Color(0x40606d) },
    energy: { value: 0 }
  }
  mesh.material.dispose()
  mesh.material = new T.ShaderMaterial({
    uniforms: uniform,
    vertexShader: [
      'attribute float along;varying float dist; varying float sheen;',
      'void main(){',
      'dist=along; sheen=max(0.,dot(normalize(normalMatrix*normal),normalize(vec3(-.25,.65,.8))));',
      'gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}'
    ].join('\n'),
    fragmentShader: [
      'uniform float fill,energy;uniform vec3 base,color; varying float dist,sheen;',
      'void main(){',
      'float v=1.-smoothstep(fill-.02,fill+.004,dist);',
      'float h=energy*exp(-pow(abs(dist-fill)*12.,2.));',
      'vec3 c=mix(base*(.55+.65*sheen),color*(.58+.45*sheen)+.18*h,v);',
      'gl_FragColor=vec4(c+h*color*.6,1.);',
      '#include <colorspace_fragment>',
      '}'
    ].join('\n')
  })
  return uniform
}

function release(root) {
  const used = new Set()
  root.traverse((obj) => {
    if (obj.geometry) used.add(obj.geometry)
    if (obj.material) for (const m of [obj.material].flat()) used.add(m)
  })
  for (const object of used) object.dispose()
}

function setLighting(world, renderer) {
  const generator = new T.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const env = generator.fromScene(room, 0.05)
  room.dispose()
  generator.dispose()
  world.environment = env.texture
  world.environmentIntensity = 0.54
  const lamps = [
    [0xffebd1, 2.23, -6, 10, 6],
    [0x88dbff, 1.83, 6, 6, -7],
    [0xabefff, 0.75, -6, 1, -8]
  ]
  for (const [color, power, x, y, z] of lamps) {
    const light = new T.DirectionalLight(color, power)
    light.position.set(x, y, z)
    world.add(light)
  }
  world.add(new T.HemisphereLight(0xfff2db, 0x103144, 0.59))
  return env
}

function decorate(model, world, texture) {
  const bases = []
  const tracks = []
  const byId = new Map()
  const ringGeo = new T.RingGeometry(1, 1.027, 80)
  const beadGeo = new T.SphereGeometry(0.082, 14, 10)
  const flat = new T.PlaneGeometry(1, 1)
  const circle = new T.RingGeometry(1, 1.009, 80)
  const fx = (geometry, opacity, additive = true) => {
    const m = new T.MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      opacity,
      side: T.DoubleSide,
      toneMapped: false,
      blending: additive ? T.AdditiveBlending : T.NormalBlending,
      map: geometry === flat ? texture : null
    })
    const obj = new T.Mesh(geometry, m)
    obj.rotation.x = -Math.PI / 2
    return obj
  }
  const sections = []
  model.traverse((obj) => {
    if (obj.userData.kind === 'station' || obj.userData.kind === 'track') sections.push(obj)
  })
  const originals = new Set()
  for (const group of sections) {
    if (group.userData.kind === 'station') {
      const { code } = group.userData
      const ring = group.children.find((m) => m.userData.kind === 'lens')
      const sculpture = group.children.find((m) => m.userData.kind === 'symbol')
      const mats = []
      const solids = []
      sculpture.traverse((obj) => {
        if (!obj.isMesh) return
        const old = obj.material
        originals.add(old)
        const mat = old.clone()
        mats.push({ mat, color: old.color.clone(), light: old.emissiveIntensity })
        obj.material = mat
      })
      group.traverse((o) => {
        if (!o.isMesh) return
        solids.push(o)
        if (o.material.name === 'Enamel') {
          o.material.color.setRGB(0.015, 0.052, 0.068)
          o.material.roughness = 0.39
          o.material.metalness = 0.44
        }
      })
      ring.material.dispose()
      ring.material = new T.MeshBasicMaterial({ color: palette.pending, toneMapped: false })
      const contact = fx(flat, 0.88, false)
      contact.material.color.set(0x010c10)
      contact.scale.set(1.58, 1.32, 1)
      contact.position.set(0.077, 0.018, -0.058)
      group.add(contact)
      const shadow = fx(flat, 0.42, false)
      shadow.material.color.set(0x000000)
      shadow.scale.setScalar(5.3)
      const pool = fx(flat, 0.32)
      pool.scale.setScalar(4.75)
      const rim = fx(ringGeo, 0.45)
      const glow = fx(flat, 0.15)
      const ping = fx(circle, 0.39)
      rim.position.y = -0.206
      ping.position.y = -0.23
      glow.position.y = -0.385
      glow.scale.setScalar(3.62)
      group.add(glow, rim, ping)
      world.add(pool, shadow)
      const data = {
        code,
        group,
        home: group.position.clone(),
        sculpture,
        solids,
        ring,
        shadow,
        pool,
        glow,
        rim,
        ping,
        mats,
        state: '',
        point: new T.Vector3(),
        screen: new T.Vector3(),
        scale: group.scale.x,
        last: -1000
      }
      byId.set(code, data)
      bases.push(data)
    } else {
      const { from, to } = group.userData
      const wire = group.children.find((o) => o.userData.kind === 'wire')
      const route = JSON.parse(wire.userData.route).map((a) => new T.Vector3(...a))
      const shades = optic(wire, route)
      const tube = group.children.find((o) => o.userData.kind === 'pipe')
      tube.material.color.set(0x29444b)
      tube.material.metalness = 0.62
      tube.material.roughness = 0.31
      const light = new T.Mesh(
        beadGeo,
        new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
      )
      const trail = new T.Sprite(
        new T.SpriteMaterial({
          map: texture,
          depthWrite: false,
          transparent: true,
          blending: T.AdditiveBlending,
          toneMapped: false
        })
      )
      trail.scale.setScalar(0.98)
      light.add(trail)
      light.visible = false
      world.add(light)
      group.matrixAutoUpdate = false
      tracks.push({ group, from, to, route, shades, light, trail, last: -1000, state: '' })
    }
  }
  originals.forEach((m) => m.dispose())
  if (bases.length !== 15 || tracks.length < 14) throw new Error('无法解析拓扑模型')
  return { bases, tracks, byId }
}

function colorSculpture(base) {
  const s = base.state
  const focus = base.hot
  const muted = s === 'skipped' && !focus
  const passive = s === 'pending' && !focus
  for (const { mat, color, light } of base.mats) {
    mat.color.copy(color)
    if (muted || passive) {
      mat.color.lerp(new T.Color(0.103, 0.17, 0.2), muted ? 0.73 : 0.13)
      mat.color.multiplyScalar(muted ? 0.45 : 0.79)
    }
    mat.emissiveIntensity = light * (muted ? 0.05 : passive ? 0.38 : 1)
    mat.envMapIntensity = muted ? 0.21 : passive ? 0.68 : 1
  }
  const tint = focus && dormant(s) ? 0xaffdf8 : palette[s] || palette.pending
  for (const o of [base.glow, base.pool, base.ping, base.rim, base.ring]) o.material.color.set(tint)
}

function animateBase(base, time, motion) {
  const { state, hot, sculpture, group, home, glow, pool, rim, ping } = base
  const duration = Math.max(0, time - base.last - (base.arrival || 0))
  const started = motion && duration < 670 && !dormant(state)
  const running = state === 'running'
  const wave = running && motion ? 0.5 - 0.5 * Math.cos(duration * 0.006) : 0.52
  const phase = started ? Math.min(1, duration / 580) : 1
  const bump = Math.sin(Math.PI * phase)
  const resting = dormant(state)
  const strength = hot ? 0.95 : resting ? 0 : running ? 0.87 + wave * 0.45 : 0.67
  const fade = started ? Math.min(1, duration / 160) : 1
  const intensity = (strength + 0.5 * bump) * fade
  if (motion && !resting && !hot)
    base.ring.material.color.set(palette[state]).multiplyScalar(0.13 + fade * (1 + 0.82 * bump))
  group.position.y = home.y + (hot ? 0.06 : 0) + bump * 0.043
  sculpture.position.y =
    (running ? 0.1 + wave * 0.09 : hot ? 0.115 : resting ? 0 : 0.038) + 0.14 * bump
  rim.visible = ping.visible = !resting || hot
  rim.scale.setScalar((hot ? 1.087 : 1.015) + 0.035 * bump)
  rim.material.opacity = hot ? 0.94 : intensity
  ping.scale.setScalar(1.04 + (started ? 0.47 * phase : running ? 0.28 * wave : 0.116))
  ping.material.opacity = started
    ? (1 - phase) * fade * 0.92
    : running
      ? 0.56 - 0.41 * wave
      : hot
        ? 0.42
        : 0.11
  glow.visible = pool.visible = !resting || hot
  pool.material.opacity = 0.23 * intensity
  glow.material.opacity = 0.49 * intensity
  return started || (motion && running)
}

function animateTrack(track, time, motion, small) {
  const { state, shades, light, route, last } = track
  const active = !dormant(state)
  const moving = motion && active
  const dt = Math.max(0, time - last)
  const traveling = moving && dt < 245
  const repeating = moving && state === 'running'
  const t = traveling ? dt / 245 : repeating ? ((dt - 245) % 1260) / 950 : 1
  shades.fill.value = active ? (traveling ? t : 1.1) : 0
  shades.energy.value = traveling ? 1 : 0
  light.visible = (traveling || repeating) && t > 0.01 && t < 0.99
  if (light.visible) {
    const x = t * (route.length - 1),
      j = Math.floor(x)
    light.position.lerpVectors(route[j], route[j + 1], x - j)
    if (small) light.position.applyMatrix4(compact)
    light.position.y += 0.04
    light.scale.setScalar(Math.min(1.3, t * 9, (1 - t) * 9))
  }
  return traveling || repeating
}

export function beginTopology({ canvas, data, labels, onSelect, onReady, onUnavailable }) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance'
  })
  renderer.setPixelRatio(Math.min(2, Math.max(1.4, window.devicePixelRatio || 1)))
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.71
  const world = new T.Scene()
  const environment = setLighting(world, renderer)
  const texture = illumination()
  const camera = new T.OrthographicCamera(-12, 12, 6, -6, 0.1, 220)
  const controls = new OrbitControls(camera, canvas)
  const startEye = new T.Vector3(0, 36 * sine, 36 * cosine)
  const abort = new AbortController()
  const ray = new T.Raycaster()
  const pointer = new T.Vector2()
  const stage = canvas.parentElement
  let graph
  let paused = false,
    first = true,
    gone = false,
    small = false,
    frame = 0,
    viewportDirty = true
  let hover = '',
    down,
    previous = 0
  let state = { nodes: [], links: [], motion: true, selected: '' }
  let w = 0,
    h = 0,
    unit = 0
  world.add(floor())
  camera.position.copy(startEye)
  controls.enableDamping = true
  controls.dampingFactor = 0.135
  controls.rotateSpeed = 0.68
  controls.zoomSpeed = 0.87
  controls.minZoom = 0.65
  controls.maxZoom = 2.85
  controls.minPolarAngle = 0.17
  controls.maxPolarAngle = 1.34
  controls.minTargetRadius = 0
  controls.maxTargetRadius = 9
  controls.screenSpacePanning = true
  controls.update()
  controls.saveState()

  function schedule() {
    if (!frame && !gone && !paused && !document.hidden) frame = requestAnimationFrame(draw)
  }
  function changed() {
    viewportDirty = true
    schedule()
  }
  function resize() {
    const box = stage.getBoundingClientRect()
    const width = Math.round(box.width),
      height = Math.round(box.height)
    if (!width || !height) return
    w = width
    h = height
    renderer.setSize(w, h, false)
    const portrait = h > w * 1.085
    if (small !== portrait) controls.reset()
    small = portrait
    unit = Math.min(w / (small ? 14.45 : 23.44), h / (small ? 24.45 : 11.63))
    stage.classList.toggle('hide-metrics', unit < 39)
    stage.classList.toggle('compact-font', unit < 32)
    camera.left = -w / (unit * 2)
    camera.right = -camera.left
    camera.top = h / (unit * 2)
    camera.bottom = -camera.top
    camera.updateProjectionMatrix()
    if (graph) {
      for (const data of graph.bases) {
        const { group, home, pool, shadow } = data
        group.position.copy(home)
        if (small) group.position.applyMatrix4(compact)
        shadow.position.copy(group.position)
        shadow.position.y = -0.62
        pool.position.copy(group.position)
        pool.position.y = -0.598
        pool.position.z -= 0.32
      }
      for (const { group } of graph.tracks) {
        if (small) group.matrix.copy(compact)
        else group.matrix.identity()
        group.matrixWorldNeedsUpdate = true
      }
      camera.updateMatrixWorld()
      alignLabels()
    }
    changed()
  }

  function alignLabels() {
    const elements = labels()
    const sorted = []
    const taken = []
    const obstacles = []
    const scale = unit * camera.zoom
    const sinPhi = Math.cos(controls.getPolarAngle())
    const aligned =
      Math.abs(sinPhi - sine) < 0.035 && Math.abs(controls.getAzimuthalAngle()) < 0.075
    for (const base of graph.bases) {
      const el = elements.get(base.code)
      if (!el) continue
      const p = base.screen.copy(base.group.position).project(camera)
      const x = (p.x + 1) * w * 0.5
      const y = (1 - p.y) * h * 0.5
      const off = scale * base.scale * (0.37 + 0.74 * sinPhi) + (small ? 1 : 3)
      const ww = el.offsetWidth,
        hh = el.offsetHeight
      const left = Math.max(5, Math.min(w - ww - 5, x - ww / 2))
      const top = y + off
      const visible = x >= 2 && x <= w - 2 && y > 2 && top + hh <= h - 3
      obstacles.push({
        el,
        left: x - scale * 0.65,
        top: y - scale * 1.02,
        ww: 1.3 * scale,
        hh: scale * 1.4
      })
      el.classList.toggle('hide-value', top + hh + 23 > h - 3)
      sorted.push({
        el,
        left,
        top,
        ww,
        hh,
        visible,
        priority: base.hot
          ? 10
          : base.state === 'running'
            ? 9
            : base.state === 'failed'
              ? 7
              : dormant(base.state)
                ? 0
                : 2
      })
    }
    sorted.sort((a, b) => b.priority - a.priority)
    for (const rect of sorted) {
      const { el, left, top, ww, hh, visible } = rect
      const overlaps = (r) =>
        left + ww + 2 > r.left && left < r.left + r.ww + 2 && top + hh > r.top && top < r.top + r.hh
      const show =
        visible &&
        !taken.some(overlaps) &&
        (aligned || rect.priority === 10 || !obstacles.some((r) => r.el !== el && overlaps(r)))
      if (show) {
        el.style.transform = 'translate3d(' + Math.round(left) + 'px,' + Math.round(top) + 'px,0)'
        taken.push(rect)
      }
      el.style.opacity = show ? '1' : '0'
      el.style.pointerEvents = show ? 'auto' : 'none'
    }
  }

  function draw(ts) {
    frame = 0
    if (!graph || gone || paused || !w || !h) return
    const rotate = controls.update()
    const t = Math.max(performance.now(), ts)
    if (!viewportDirty && t - previous < 24 && state.motion && !rotate) {
      schedule()
      return
    }
    previous = t
    let updating = false
    for (const base of graph.bases) {
      if (animateBase(base, t, state.motion)) updating = true
    }
    for (const track of graph.tracks) {
      if (animateTrack(track, t, state.motion, small)) updating = true
    }
    renderer.render(world, camera)
    if (viewportDirty || rotate || first) alignLabels()
    viewportDirty = false
    if (first) {
      first = false
      onReady()
    }
    if (updating || rotate) schedule()
  }

  function update(next) {
    state = next
    if (!graph) return
    const now = performance.now()
    controls.enableDamping = state.motion
    for (const node of state.nodes) {
      const base = graph.byId.get(node.id)
      if (!base) continue
      const hot = node.id === next.selected || node.id === hover
      if (base.state !== node.status || base.hot !== hot) {
        if (base.state !== node.status) {
          base.last = now
          base.arrival =
            dormant(base.state) &&
            graph.tracks.some((e) => e.to === node.id && !dormant(graph.byId.get(e.from)?.state))
              ? 128
              : 0
        }
        base.state = node.status
        base.hot = hot
        colorSculpture(base)
      }
    }
    for (const track of graph.tracks) {
      const { from, to } = track
      const before = graph.byId.get(from)?.state
      const after = graph.byId.get(to)?.state
      const s =
        state.links?.find((item) => item.from === from && item.to === to)?.status ??
        (before === 'failed' || dormant(before) || after === 'skipped' ? 'pending' : after)
      if (s !== track.state) {
        if (dormant(track.state) || dormant(s)) track.last = now
        track.state = s
        track.shades.color.value.set(palette[s] || palette.pending)
        track.shades.base.value.set(s === 'skipped' ? 0x273a47 : 0x526b75)
        track.trail.material.color.set(palette[s] || palette.pending)
      }
    }
    changed()
  }

  function hit(event) {
    if (!graph || gone) return ''
    const b = canvas.getBoundingClientRect()
    pointer.set(
      (2 * (event.clientX - b.left)) / b.width - 1,
      1 - (2 * (event.clientY - b.top)) / b.height
    )
    ray.setFromCamera(pointer, camera)
    let distance = Infinity,
      id = ''
    for (const base of graph.bases) {
      const offset = ray.intersectObjects(base.solids, false)[0]?.distance
      if (offset < distance) {
        distance = offset
        id = base.code
      }
    }
    return id
  }
  function highlight(code) {
    if (hover === code) return
    hover = code
    canvas.style.cursor = code ? 'pointer' : 'grab'
    update(state)
  }
  function listen(target, type, listener, options = {}) {
    target.addEventListener(type, listener, { ...options, signal: abort.signal })
  }
  listen(canvas, 'pointerdown', (e) => {
    down = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : null
    canvas.style.cursor = 'grabbing'
  })
  listen(canvas, 'pointermove', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) down = null
    if (!e.buttons && e.pointerType === 'mouse') highlight(hit(e))
  })
  listen(canvas, 'pointerleave', () => highlight(''))
  listen(canvas, 'pointercancel', () => {
    down = null
  })
  listen(canvas, 'pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 6) onSelect(hit(e))
    down = null
    canvas.style.cursor = hover ? 'pointer' : 'grab'
  })
  listen(canvas, 'webglcontextlost', (e) => {
    e.preventDefault()
    if (!gone) onUnavailable()
  })
  listen(document, 'visibilitychange', changed)
  listen(
    canvas,
    'wheel',
    (e) => {
      if (!(
        e.ctrlKey ||
        e.metaKey ||
        document.fullscreenElement === stage.parentElement ||
        document.activeElement === canvas
      ))
        e.stopImmediatePropagation()
    },
    { capture: true, passive: true }
  )
  const observer = new ResizeObserver(resize)
  observer.observe(stage)
  const visible = new IntersectionObserver(
    (entries) => {
      paused = !entries[0].isIntersecting
      if (!paused) changed()
    },
    { rootMargin: '180px' }
  )
  visible.observe(canvas)
  controls.addEventListener('change', changed)
  new GLTFLoader()
    .parseAsync(data, '')
    .then(({ scene: model }) => {
      if (gone) {
        release(model)
        return
      }
      world.add(model)
      graph = decorate(model, world, texture)
      resize()
      update(state)
    })
    .catch(() => {
      if (!gone) onUnavailable()
    })

  return {
    update,
    highlight,
    resize,
    zoom(factor) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom)
      camera.updateProjectionMatrix()
      changed()
    },
    reset() {
      controls.enableDamping = false
      controls.update()
      controls.reset()
      controls.enableDamping = state.motion
      changed()
    },
    dispose() {
      gone = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      visible.disconnect()
      controls.removeEventListener('change', changed)
      controls.dispose()
      abort.abort()
      release(world)
      environment.dispose()
      texture.dispose()
      renderer.dispose()
    }
  }
}
