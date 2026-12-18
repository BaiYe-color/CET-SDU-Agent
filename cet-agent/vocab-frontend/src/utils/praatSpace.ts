import type { Measurement } from '@/api/pronunciation'

export type Camera = { yaw: number; tilt: number; zoom: number }
type Point = { x: number; y: number; z: number }
type Projection = { x: number; y: number; depth: number }
export type Pick = { x: number; y: number; i: number }
type Frame = {
  time: number
  intensity: number | null
  pitch: number | null
  hnr: number | null
  point: Point | null
  color: string
}
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const colors = [[255, 153, 91], [241, 208, 114], [112, 226, 192], [115, 193, 255]]
function spectrum(v: number | null) {
  if (!valid(v)) return '#9daeb4'
  const scaled = clamp((v + 5) / 35, 0, 1) * 3
  const i = Math.min(2, Math.floor(scaled))
  return 'rgb(' + colors[i].map((n, k) => Math.round(n + (scaled - i) * (colors[i+1][k] - n))).join(',') + ')'
}

function axis(values: number[], step: number) {
  const low = Math.floor(Math.min(...values) / step) * step
  const high = Math.ceil(Math.max(...values) / step) * step
  const span = Math.max(2 * step, high - low)
  return { low, span, norm: (v: number) => (v - low) / span }
}

export function buildScene(result: Measurement) {
  const chart = result.chart
  const time = chart.time_s
  const frames: Frame[] = time.map((t, i) => {
    const hz = chart.f0_hz[i]
    const db = chart.intensity_db?.[i]
    const ratio = chart.hnr_db?.[i]
    const pitch = valid(hz) && hz > 0 ? hz : null
    const intensity = valid(db) ? db : null
    const hnr = valid(ratio) && pitch != null ? ratio : null
    return { time: t, pitch, intensity, hnr, point: null, color: spectrum(hnr) }
  })
  const points = frames.filter(f => f.pitch != null && f.intensity != null && valid(f.time))
  const start = result.selection.start_s, end = result.selection.end_s
  const length = Math.max(0.01, end - start)
  const pitches = axis(points.length ? points.map(p => p.pitch!) : [0], 20)
  const intensity = axis(points.length ? points.map(p => p.intensity!) : [0], 5)
  let focus = 0
  if (points.length) {
    const sample = points[Math.floor(points.length * .45)]
    focus = frames.indexOf(sample)
    for (const f of points) {
      f.point = {
        x: ((f.time - start) / length - .5) * 10,
        y: (pitches.norm(f.pitch!) - .5) * 3.8,
        z: (.5 - intensity.norm(f.intensity!)) * 3.6,
      }
    }
  }
  return {
    frames, start, end, length, pitches, intensity, focus,
    step: result.algorithm?.step_s || .01,
    ready: points.length > 0 && end > start,
  }
}

export function drawScene(canvas: HTMLCanvasElement, scene: ReturnType<typeof buildScene>,
  camera: Camera, cursor: number, progress: number): Pick[] {
  const w = canvas.clientWidth, h = canvas.clientHeight
  const ctx = canvas.getContext('2d')
  if (!ctx || w < 32 || h < 32) return []
  const ratio = clamp(window.devicePixelRatio || 1, 1, 2)
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio)
    canvas.height = Math.round(h * ratio)
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const ca = Math.cos(camera.yaw), sa = Math.sin(camera.yaw)
  const cb = Math.cos(camera.tilt), sb = Math.sin(camera.tilt)
  const rot = ({ x, y, z }: Point) => {
    const d = z * ca - x * sa
    const depth = d * cb + y * sb
    const perspective = 24 / (24 - depth)
    return { x: (x * ca + z * sa) * perspective, y: (d * sb - y * cb) * perspective, depth }
  }
  const bounds = []
  for (const x of [-5, 5]) for (const y of [-1.9, 1.9]) for (const z of [-1.8, 1.8]) {
    bounds.push(rot({x,y,z}))
  }
  const left = Math.min(...bounds.map(p => p.x)), right = Math.max(...bounds.map(p => p.x))
  const top = Math.min(...bounds.map(p => p.y)), bottom = Math.max(...bounds.map(p => p.y))
  const scale = Math.min((w - Math.min(146, w * .22))/(right-left), (h-126)/(bottom-top)) * camera.zoom
  const project = (p: Point) => {
    const { x,y,depth } = rot(p)
    return { x: w / 2 + (x - (left+right)/2) * scale,
      y: h / 2 + 10 + (y - (top+bottom)/2) * scale, depth }
  }
  const pt = (x: number, y: number, z: number) => project({ x, y, z })
  const line = (a: Projection,b: Projection,color: string,width = 1) => {
    ctx.beginPath()
    ctx.moveTo(a.x,a.y)
    ctx.lineTo(b.x,b.y)
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke()
  }
  const label = (str: string, p: Projection, x: number, y: number, align: CanvasTextAlign = 'center', strong = false) => {
    ctx.fillStyle = strong ? '#f4eee2' : '#bbd1d1'
    ctx.textAlign = align
    ctx.textBaseline = 'middle'
    ctx.font = (strong ? '700 15px ' : '700 13px ') + '"Microsoft YaHei",sans-serif'
    const width = ctx.measureText(str).width
    const offset = align === 'center' ? width / 2 : align === 'right' ? width : 0
    const tx = p.x + x, ty = p.y + y
    if (tx < -12 || tx > w + 12 || ty < 43 || ty > h - 10) return
    ctx.fillText(str, clamp(tx, offset + 7, w - width + offset - 7), ty)
  }
  const axis = 'rgba(170,222,214,.53)', grid = 'rgba(141,198,201,.17)'
  const near = ca >= 0 ? 1.8 : -1.8
  const side = ca >= 0 ? -5 : 5
  const ground = -1.9
  const back = -near
  const xSign = sa >= 0 ? 1 : -1
  ctx.lineCap = 'round'
  for (let i = 0; i <= 10; i++) {
    const x = i - 5
    line(pt(x,ground,near),pt(x,ground,back),grid)
    line(pt(x,ground,back),pt(x,1.9,back),grid)
    if (i % (w < 520 ? 5 : 2) === 0 && Math.abs(ca) > .32) {
      label((scene.start + scene.length * i / 10).toFixed(2),pt(x,ground,near),0,15)
    }
  }
  for (let i = 0; i <= 4; i++) {
    const y = ground + .95 * i, z = 1.8 - .9 * i
    line(pt(-5, y, back), pt(5, y, back), i === 0 ? axis : grid)
    line(pt(-5, ground, z), pt(5, ground, z), z === near ? axis : grid)
    if (Math.abs(cb) > .33 && i % 2 === 0)
      label((scene.pitches.low + scene.pitches.span * i / 4).toFixed(0), pt(side, y, back), -11, 0, 'right')
    if (i % (w < 520 ? 4 : 2) === 0 && Math.abs(ca) > .35 && Math.abs(sb) > .2)
      label((scene.intensity.low + scene.intensity.span * i / 4).toFixed(1),pt(-side,ground,z),13,-3,'left')
  }
  line(pt(side,ground,back), pt(side,1.9,back), axis)
  line(pt(-side,ground,back), pt(-side,ground,near), axis)
  if (Math.abs(ca) > .32) {
    label('时间 / s', pt(0,ground,near),0,38,'center',true)
    label('音高 / Hz',pt(side,1.9,back),-6,-21,'center',true)
    const edge = [pt(-side,ground,near), pt(-side,ground,back)].sort((a,b) => a.y - b.y)[0]
    label('强度 / dB',edge,17,-26,'center',true)
  } else {
    label('强度 / dB',pt(-side,ground,0),xSign*36,18,'center',true)
  }
  const visible = Math.ceil(scene.frames.length * progress)
  const nodes: (Projection | null)[] = []
  const picks: Pick[] = []
  const strip: {i: number; a: Projection; b: Projection; color:string}[] = []
  for (let i=0; i<visible; i++) {
    const f = scene.frames[i]
    const p = f.point && project(f.point)
    nodes.push(p)
    if (!p || !f.point) continue
    picks.push({i, x:p.x, y:p.y})
    const prev = nodes[i-1]
    if (prev && f.time - scene.frames[i-1].time <= scene.step * 1.6) {
      const base = project({...f.point, y: ground})
      const prevBase = project({...scene.frames[i-1].point!, y: ground})
      ctx.beginPath()
      ctx.moveTo(prev.x,prev.y)
      ctx.lineTo(p.x,p.y)
      ctx.lineTo(base.x,base.y)
      ctx.lineTo(prevBase.x,prevBase.y)
      ctx.closePath()
      ctx.fillStyle = f.color
      ctx.globalAlpha = .11
      ctx.fill()
      ctx.globalAlpha = .55
      line(base,prevBase,f.color,1.4)
      ctx.globalAlpha = 1
      strip.push({ i, a: prev, b: p, color: f.color })
    }
    if (i % Math.max(1, Math.floor(scene.frames.length / 65)) === 0) {
      ctx.globalAlpha = .28
      line(p,project({...f.point,y:ground}), f.color,.9)
      ctx.globalAlpha = 1
    }
  }
  strip.sort((a,b) => (a.a.depth + a.b.depth) - (b.a.depth + b.b.depth))
  for (const {a,b,color} of strip) {
    const diameter = clamp(6 + b.depth * .48, 3, 9)
    ctx.globalAlpha = .12
    line(a,b,color,diameter*2.1)
    ctx.globalAlpha = 1
    line(a,b,color,diameter)
    ctx.globalAlpha = .36
    line({...a, y:a.y-1},{...b, y:b.y-1},'#ffffff',1.35)
  }
  ctx.globalAlpha = 1
  for (const p of picks) {
    if (nodes[p.i-1] || nodes[p.i+1]) continue
    ctx.beginPath()
    ctx.arc(p.x,p.y,2.6,0,Math.PI*2)
    ctx.fillStyle = scene.frames[p.i].color
    ctx.fill()
  }
  const active = scene.frames[cursor]
  if (active && cursor < visible) {
    const x = ((active.time-scene.start)/scene.length - .5)*10
    ctx.setLineDash([4,4])
    line(pt(x,ground,near),pt(x,ground,back),'#ffefc4',1.5)
    if (active.point) {
      const p = project(active.point)
      line(p,project({...active.point, y:ground}), '#ffefc4',1.5)
      line(p,project({...active.point, z:back}), '#d4f8fa')
      ctx.setLineDash([])
      const light = ctx.createRadialGradient(p.x,p.y,1,p.x,p.y,24)
      light.addColorStop(0, '#fffbdbbc')
      light.addColorStop(1, '#ffe4b000')
      ctx.fillStyle = light
      ctx.fillRect(p.x-24,p.y-24,48,48)
      ctx.beginPath()
      ctx.arc(p.x,p.y,7,0,Math.PI*2)
      ctx.fillStyle = '#142c32'
      ctx.fill()
      ctx.lineWidth=2.5
      ctx.strokeStyle='#ffefc4'
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(p.x,p.y,3,0,Math.PI*2)
      ctx.fillStyle=active.color
      ctx.fill()
    }
    ctx.setLineDash([])
  }
  return picks
}
