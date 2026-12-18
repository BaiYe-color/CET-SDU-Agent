import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import EssayStudio from '../essayBlocks/EssayStudio.vue'
import { createDraft, join, family, detach, restore, missingPiece, warnings } from '../essayBlocks/composition'
import { breaks, chainFor, inlet, outlet, plan, repairOrder, stepPosition } from '../essayBlocks/connections'
import { examples } from '../essayBlocks/content'
import { blockShape, outline, profile } from '../essayBlocks/notch'

describe('按论述关系拼接', () => {
  it('保留可选顺序、整段移动、切换句型和草稿语料', () => {
    const draft = createDraft(0)
    for (const id of [5,7,8,1,2,4]) expect(join(draft,id,0)).toBe('')
    expect(draft.paragraphs.flat()).toEqual([1,5,7,8,2,4,9])
    join(draft,7,2)
    expect(draft.paragraphs.flat()).toEqual([1,5,7,8,2,4,9])
    expect(chainFor(draft.paragraphs.flat(),7)).toEqual([7,8])
    expect(stepPosition([5,7,8,2,4],7,1)).toBe(3)
    expect(join(draft,7,2,3)).toBe('')
    expect(draft.paragraphs.flat()).toEqual([1,5,2,4,7,8,9])
    expect(missingPiece(draft)).toBeUndefined()
    draft.values.topic='independent thinking'
    expect(restore(JSON.parse(JSON.stringify(draft)),0)).toEqual(draft)
  })
  it('允许跳过让步，补入让步后也能衔接反驳', () => {
    const draft = createDraft(1)
    for (const id of [1,5,2]) join(draft,id,0)
    expect(missingPiece(draft)?.[0]).toBe(4)
    join(draft,4,0)
    expect(missingPiece(draft)).toBeUndefined()
    join(draft,3,0)
    expect(draft.paragraphs.flat()).toEqual([1,5,2,3,4,9])
    expect(detach(draft,3)).toBe('')
    expect(draft.paragraphs.flat()).toEqual([1,5,2,4,9])
    expect(warnings(draft)).toEqual([])
  })
  it('拒绝孤立的分析、让步和反驳，失败时保留原文与句型', () => {
    const draft=createDraft(1)
    expect(join(draft,7,0)).toContain('论点')
    join(draft,1,3)
    join(draft,5,0)
    const data=JSON.stringify(draft)
    for (const id of [3,4,8]) {
      expect(join(draft,id,1)).toBeTruthy()
      expect(JSON.stringify(draft)).toBe(data)
    }
    expect(missingPiece(draft)).toBeDefined()
    join(draft,7,0)
    expect(missingPiece(draft)?.[0]).toBe(8)
    expect(join(draft,6,0)).toContain('分析')
    join(draft,8,1)
    expect(missingPiece(draft)).toBeUndefined()
    expect(detach(draft,7)).toContain('例证')
    expect(detach(draft,5)).toContain('论点')
    expect(join(draft,2,1,2)).toBeTruthy()
    expect(join(draft,8,0,1)).toBeTruthy()
    expect(draft.paragraphs.flat()).toEqual([1,5,7,8,9])
    expect(draft.variants[8]).toBe(1)
  })
  it('旧草稿保留原顺序，修复前拦截运行', () => {
    const old=createDraft(0,true)
    old.paragraphs=[[1,5],[8,7],[3,4,2],[9]]
    const loaded=restore(old,0)
    expect(loaded.paragraphs.flat()).toEqual(old.paragraphs.flat())
    expect(loaded.values).toEqual(old.values)
    expect(missingPiece(loaded)?.[1]).toContain('例证')
    const order=repairOrder(loaded.paragraphs.flat().slice(1,-1))
    expect(order).toEqual([5,7,8,2,3,4])
    expect(breaks(order)).toEqual([])
  })
  it('范文与所有可达的落点都符合论述顺序', () => {
    for (const i of examples.keys()) expect(missingPiece(createDraft(i,true))).toBeUndefined()
    const seen=new Set<string>()
    const visit=(body:number[])=>{
      const key=body.join()
      if (seen.has(key)) return
      seen.add(key)
      expect(breaks(body)).toEqual([])
      if (body.length) expect(body[0]).toBe(5)
      for (const [i,id] of body.entries()) {
        expect(inlet(id)).toBe(outlet(body[i-1] ?? 1))
        if (id===3) expect(body[i-1]).toBe(2)
        if (id===4) expect([2,3]).toContain(body[i-1])
        if (id===8) expect(body[i-1]).toBe(7)
      }
      for (let id=2;id<=8;id++) for(let at=0;at<=body.length;at++){
        const target=plan(body,id,at)
        if (!target.reason) visit(target.order)
      }
    }
    visit([])
    expect(seen.has('5,2,4,7,8')).toBe(true)
    expect(seen.has('5,7,8,2,3,4')).toBe(true)
    expect(seen.has('5,2,6,4')).toBe(false)
  })
  it('同色积木的上口和下口完全一致，跨组保留不同位置', () => {
    const shape = (id:number) => {
      const {top,bottom}=profile(family(id))
      return outline(340,55,undefined,top,bottom)
    }
    expect(shape(2)).toBe(shape(3))
    expect(shape(3)).toBe(shape(4))
    expect(shape(6)).toBe(shape(7))
    expect(shape(7)).toBe(shape(8))
    expect(new Set([2,5,6].map(shape)).size).toBe(3)
    const {top,bottom}=profile(0)
    const frame=outline(360,210,{spine:18,opening:48,closing:160},top,bottom)
    expect(frame).toContain('H66 q-3')
    expect(frame).toContain('H171 c2')
  })
  it('同色积木仍要符合语义依赖', () => {
    expect(plan([5,2,4],3,3).reason).toBeTruthy()
    expect(plan([5,2,4],3,2).reason).toBe('')
    expect(plan([5,6],8,2).reason).toContain('例证')
    expect(plan([5,7],8,2).reason).toBe('')
  })
  it('保留原有四段草稿', () => {
    const draft = createDraft(0,true)
    expect(draft.paragraphs).toEqual([[1,5],[2,3,4],[6,7,8],[9]])
    expect(restore(draft,0)).toEqual(draft)
  })
  it.each([[184,42],[355,78.25],[872.5,109]])('宽度 %s 高度 %s 的正文梯形口上下居中', (width,height) => {
    const path = outline(width,height)
    const seams = [...path.matchAll(/H([\d.]+) (c[^H]+)/g)]
    expect(seams.map(m=>Number(m[1]))).toEqual([width/2-18,width/2+18])
    const coords = (d:string) => d.trim().split(/\s+/).map(v=>Number(v.replace(/^[clh]/,'')))
    const top = coords(seams[0][2])
    const bottom = coords(seams[1][2])
    expect(top.filter((_,i)=>i%2===0).slice(0,7)).toEqual([2,3,4,4,1,2,4])
    expect(top[14]).toBe(12)
    expect(bottom).toEqual(top.map((v,i)=>(i<15 ? i%2===0 : i%2===1) ? -v : v))
  })
  it.each([184,339,815.0625])('宽度 %s 下思辨靠右，论点靠左，例证居中', width => {
    const anchors=(id:number)=>{
      const {top,bottom}=profile(family(id))
      const path=outline(width,56,undefined,top,bottom)
      return [...path.matchAll(/H([\d.]+) [qc]/g)].map(m=>Number(m[1]))
    }
    for (const id of [2,3,4]) expect(anchors(id)).toEqual([width-58,width-4,width-12,4])
    for (const id of [6,7,8]) expect(anchors(id)).toEqual([width/2-18,width-4,width/2+18,4])
    expect(anchors(5)).toEqual([12,width-4,48,4])
  })
  it('跨色相邻积木直接咬合，积木库和画布上的接口始终相同', async () => {
    const studio=mount(EssayStudio,{props:{level:'CET-6',busy:false,model:'',modelName:'',mode:'local'}})
    try {
      await studio.get('.sample').trigger('click')
      const frame=studio.get('.assembly > .block-outline')
      const blocks=studio.findAll('.assembly > .brick')
      expect(blocks.map(b=>b.attributes('data-block'))).toEqual(['1','5','2','3','4','6','7','8','9'])
      let expected=frame.attributes('data-in')
      for (const [i,block] of blocks.entries()) {
        if (i>0) expect(blocks[i-1].element.nextElementSibling).toBe(block.element)
        if (i===0 || i===blocks.length-1) continue
        const svg=block.get('.block-outline')
        expect(svg.attributes('data-in')).toBe(expected)
        const id=Number(block.attributes('data-block'))
        expect(svg.attributes('data-in')).toBe(blockShape(id).top)
        expected=blockShape(id).bottom
        expect(svg.attributes('data-out')).toBe(expected)
      }
      expect(frame.attributes('data-out')).toBe(expected)
      for (const id of [8,7,6]) await studio.get(`[data-block="${id}"] .remove`).trigger('click')
      expect(frame.attributes('data-out')).toBe(blockShape(1).bottom)
      expect(studio.get('[data-block="4"] .block-outline').attributes('data-out')).toBe(frame.attributes('data-out'))
      expect(blockShape(5).bottom).toBe(blockShape(6).top)
      expect(blockShape(7).bottom).toBe(blockShape(8).top)
      expect(blockShape(7).bottom).not.toBe(blockShape(6).top)
    } finally {
      studio.unmount()
      localStorage.removeItem('cet-essay-studio-v2-CET-6')
    }
  })
  it.each([11,15,18])('首尾内侧沿 %s 像素侧边对齐正文', spine => {
    const frame = outline(460,212,{spine,opening:54.5,closing:160,endGap:6},'left','center')
    const center=spine+(460-spine-6)/2
    expect(frame).toContain('V50.5 q0 4 -4 4 H'+(spine+48)+' q-3')
    expect(frame).toContain('V156 q0 4 4 4 H'+(center-18)+' c')
    expect(frame.match(/ Z/g)).toHaveLength(1)
  })
})
