import { joints } from './connections'

export type Notch = 'left' | 'center' | 'right' | 'arch'

type Frame = { spine: number; opening: number; closing: number; endGap?: number }

const profiles: Record<number, { top:Notch; bottom:Notch }> = {
  0: { top:'left', bottom:'center' },
  1: { top:'left', bottom:'left' },
  2: { top:'right', bottom:'right' },
  3: { top:'center', bottom:'center' },
}

export function profile(group:number) {
  return profiles[group]
}

const ports = {claim:'left',main:'center',debate:'right',analysis:'arch'} as const

export function blockShape(id:number) {
  const edge = joints[id === 9 ? 1 : id]
  return {top:ports[edge.top],bottom:ports[edge.bottom]}
}

function joint(left:number, width:number, d:1 | -1, side:Notch) {
  if (side==='arch') {
    const start=left+width/2-d*15
    return `H${start} c${d*6} 0 ${d*5} 8 ${d*15} 8 s${d*9} -8 ${d*15} -8`
  }
  if (side==='left') {
    const start=left+(d===1 ? 12 : 48)
    return `H${start} q${d*3} 0 ${d*3} 3 v2 q0 3 ${d*3} 3 h${d*24} q${d*3} 0 ${d*3} -3 v-2 q0 -3 ${d*3} -3`
  }
  if (side==='right') {
    const start=left+width-(d===1 ? 58 : 12)
    const tab=`c${d*4} 0 ${d*3} 8 ${d*7} 8 h${d*6} c${d*4} 0 ${d*3} -8 ${d*7} -8`
    return `H${start} ${tab} h${d*6} ${tab}`
  }
  const start=left+width/2-d*18
  const step = d * 4
  const shoulder = (dy: number) => [
    `c${step/2} 0 ${step*0.75} ${dy} ${step} ${dy*2}`,
    `l${step} ${dy*4}`,
    `c${step/4} ${dy} ${step/2} ${dy*2} ${step} ${dy*2}`
  ].join(' ')
  return `H${start} ${shoulder(1)} h${step*3} ${shoulder(-1)}`
}

export function outline(w: number, h: number, frame?: Frame, top:Notch='center', bottomPort:Notch='center') {
  const right = (y: number) => `H${w-4} q4 0 4 4 V${y-4} q0 4 -4 4`
  const bottom = 'H4 q-4 0 -4 -4 Z'
  if (!frame) return `M0 4 Q0 0 4 0 ${joint(0,w,1,top)} ${right(h)} ${joint(0,w,-1,bottomPort)} ${bottom}`
  const { spine, opening, closing, endGap=0 } = frame
  const innerWidth=w-spine-endGap
  return [
    'M0 4 Q0 1 4 -1 C26 -13 68 -13 92 0',
    right(opening), joint(spine,innerWidth,-1,top),
    `H${spine+4} q-4 0 -4 4 V${closing-4} q0 4 4 4`,
    joint(spine,innerWidth,1,bottomPort), right(h), bottom
  ].join(' ')
}
