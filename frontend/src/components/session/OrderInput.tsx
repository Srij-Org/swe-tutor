// Lines to put in order: a program's (`parsons`), or the steps code goes through (`trace`), which are sentences with
// code in them, not code. A line is dragged, or moved by keys that stay with it; the answer changes when it's let go.
import clsx from 'clsx'
import { ArrowDown, ArrowUp, RotateCcw, X, type LucideIcon } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { ItemPayload } from '../../api'
import { motionAllowed } from '../../calm'
import { altChord, isMac } from '../../platform'
import { INLINE, Markdown } from '../Markdown'
import { Tip } from '../ui'
import type { Draft } from './ItemInputs'
import { idsOf, moved, slotFor } from './order'

type Side = 'waiting' | 'placed'
/** A line taken hold of: where it and the pointer were then, where the pointer is now, and whether that's a drag yet. */
type Held = { id: number; from: Side; top: number; height: number; scrolled: number; startX: number; startY: number; x: number; y: number; dragged: boolean }
/** A line being dragged: how far it has come, which list it's over, and the place it would take in the order. */
type Drag = { id: number; from: Side; height: number; x: number; y: number; over: Side | null; at: number }

const GAP = 6 // between lines (gap-1.5)
const SLOP = 5 // a press that moves less than this is a click
const REACH = 80 // how far outside a list still counts as over it
const EDGE = 56 // this near the top or bottom of the page, it scrolls

const away = (box: DOMRect, x: number, y: number) =>
  Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom))

/** The part of the page that scrolls round this. */
function scrollerOf(el: Element | null): Element | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p
  return null
}

export function OrderInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const all = item.lines ?? []
  const texts = draft.lines ?? []
  const steps = item.kind === 'trace'
  const [noun, nouns] = steps ? ['step', 'steps'] : ['line', 'lines']
  // Lines go by their number in the question (order.ts): one that moves is the same line, and keeps the keyboard.
  const [known, setKnown] = useState<number[]>([])
  const placed = idsOf(texts, all, known)
  const waiting = all.map((_, i) => i).filter((i) => !placed.includes(i))
  const textOf = (id: number) => all[id] ?? texts[placed.indexOf(id)]
  // The line you're at in each list: the one Tab comes to and, in the order, the one the buttons above it move.
  const [at, setAt] = useState<Partial<Record<Side, number>>>({})
  const stop = (side: Side, list: number[]) => (list.includes(at[side] ?? -1) ? at[side] : list[0])
  const picked = placed.includes(at.placed ?? -1) ? at.placed : undefined
  const [said, setSaid] = useState('')
  const [drag, setDrag] = useState<Drag | null>(null)
  const keysId = useId()
  const outKey = isMac() ? '⌫' : 'Backspace'

  const rows = useRef(new Map<number, HTMLElement>())
  const columns = useRef<Partial<Record<Side, HTMLElement | null>>>({})
  const grid = useRef<HTMLDivElement>(null) // round both lists
  const box = useRef<HTMLDivElement>(null) // round the order
  const held = useRef<Held | null>(null)
  const noClick = useRef(false) // the press that's ending was a drag
  const focusNext = useRef<number | undefined>(undefined)
  const slideFrom = useRef<Map<number, DOMRect> | null>(null)

  const focusLine = (id: number | undefined) => id !== undefined && rows.current.get(id)?.querySelector('button')?.focus()
  const measure = () => (slideFrom.current = new Map([...rows.current].map(([id, row]) => [id, row.getBoundingClientRect()])))
  // After a change: the keyboard stays with its line, and every line slides from where it was seen last.
  useLayoutEffect(() => {
    const was = slideFrom.current
    focusLine(focusNext.current)
    focusNext.current = undefined
    slideFrom.current = null
    if (!was || !motionAllowed()) return
    for (const [id, row] of rows.current) {
      const before = was.get(id)
      row.getAnimations?.().forEach((a) => a.cancel())
      const now = row.getBoundingClientRect()
      if (!before || (before.x === now.x && before.y === now.y)) continue
      row.animate?.([{ transform: `translate(${before.x - now.x}px, ${before.y - now.y}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    }
  })

  const change = (order: number[], stops: Partial<Record<Side, number>>, focus: number | undefined, say: string) => {
    measure()
    focusNext.current = focus
    setKnown(order)
    setAt({ ...at, ...stops })
    setSaid(say)
    setDraft({ lines: order.map(textOf) })
  }
  /** Of the lines left once this one has gone, the one you're at: the next, or the last. */
  const after = (list: number[], id: number) => {
    const rest = list.filter((l) => l !== id)
    return rest[Math.min(list.indexOf(id), rest.length - 1)]
  }
  const nowAt = (i: number, of: number) => `Now ${noun} ${i + 1} of ${of}.`
  const add = (id: number) => {
    const next = after(waiting, id)
    change([...placed, id], { waiting: next, placed: id }, next ?? id, nowAt(placed.length, placed.length + 1))
  }
  const takeOut = (id: number) => {
    const next = after(placed, id)
    change(placed.filter((p) => p !== id), { waiting: id, placed: next }, next ?? id, 'Taken out.')
  }
  const move = (id: number, to: number) => {
    const from = placed.indexOf(id)
    if (to === from || to < 0 || to >= placed.length) return
    change(moved(placed, from, to), { placed: id }, id, nowAt(to, placed.length))
  }

  const letGo = () => {
    held.current = null
    if (drag) measure() // (it slides back)
    setDrag(null)
  }
  const onKeyDown = (e: KeyboardEvent, side: Side, id: number) => {
    if (held.current?.dragged) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      return letGo()
    }
    if (e.metaKey || e.ctrlKey) return
    const list = side === 'placed' ? placed : waiting
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (by && e.altKey) {
      if (side === 'placed') move(id, placed.indexOf(id) + by)
    } else if (by) focusLine(list[list.indexOf(id) + by])
    else if (e.altKey) return // ⌥← goes back a question
    else if (e.key === 'ArrowRight' && side === 'waiting') focusLine(stop('placed', placed))
    else if (e.key === 'ArrowLeft' && side === 'placed') focusLine(stop('waiting', waiting))
    else if ((e.key === 'Backspace' || e.key === 'Delete') && side === 'placed') {
      if (!e.repeat) takeOut(id)
    } else return
    e.preventDefault()
  }

  /** Where the line being dragged is, and where it would land. Asked for afresh as it's let go: a quick drag is over
   * before the page has drawn its last move. */
  const where = (h: Held): Drag | null => {
    const { waiting: left, placed: right } = columns.current
    if (!box.current || !left || !right) return null
    const [toLeft, toRight] = [left, right].map((c) => away(c.getBoundingClientRect(), h.x, h.y))
    const first = box.current.getBoundingClientRect().top + box.current.clientTop + parseFloat(getComputedStyle(box.current).paddingTop)
    const heights = placed.filter((p) => p !== h.id).map((p) => rows.current.get(p)?.offsetHeight ?? 0)
    return {
      id: h.id,
      from: h.from,
      height: h.height,
      x: h.x - h.startX,
      y: h.y - h.startY + (scrollerOf(box.current)?.scrollTop ?? 0) - h.scrolled,
      over: Math.min(toLeft, toRight) > REACH ? null : toRight <= toLeft ? 'placed' : 'waiting',
      at: slotFor(h.top + h.y - h.startY - first, heights, GAP),
    }
  }
  const onPointerDown = (e: PointerEvent<HTMLElement>, from: Side, id: number) => {
    const pressed = e.target as Element
    // A finger scrolls the page, so it drags by a line's number only.
    if (disabled || e.button !== 0 || (e.pointerType !== 'mouse' && !pressed.closest('[data-grip]'))) return
    noClick.current = false
    pressed.setPointerCapture?.(e.pointerId)
    const { top, height } = e.currentTarget.getBoundingClientRect()
    const [x, y] = [e.clientX, e.clientY]
    held.current = { id, from, top, height, scrolled: scrollerOf(e.currentTarget)?.scrollTop ?? 0, startX: x, startY: y, x, y, dragged: false }
  }
  const onPointerMove = (e: PointerEvent) => {
    const h = held.current
    if (!h) return
    if (!e.buttons) return letGo() // let go of somewhere else
    h.x = e.clientX
    h.y = e.clientY
    if (!h.dragged) {
      if (Math.hypot(h.x - h.startX, h.y - h.startY) < SLOP) return
      h.dragged = noClick.current = true
      focusLine(h.id) // so Esc reaches it
    }
    setDrag(where(h))
  }
  const onPointerUp = () => {
    const last = held.current?.dragged ? where(held.current) : null
    held.current = null
    setTimeout(() => (noClick.current = false)) // (the click comes straight after this)
    if (!last) return
    const { id, from, over, at: to } = last
    if (disabled || over === null || (from === over && (from === 'waiting' || placed.indexOf(id) === to))) return letGo()
    setDrag(null)
    if (over === 'waiting') takeOut(id)
    else if (from === 'placed') move(id, to)
    else change([...placed.slice(0, to), id, ...placed.slice(to)], { waiting: after(waiting, id), placed: id }, id, nowAt(to, placed.length + 1))
  }
  // A line held near the page's edge scrolls it, as far as the lists go; the line keeps to the pointer meanwhile.
  const keepUp = useEffectEvent(() => held.current && setDrag(where(held.current)))
  const dragging = drag !== null
  useEffect(() => {
    const page = dragging ? scrollerOf(box.current) : null
    if (!page) return
    let last = page.scrollTop
    let frame = requestAnimationFrame(function step() {
      const view = page.getBoundingClientRect()
      const lists = grid.current?.getBoundingClientRect()
      const [top, bottom] = [view.top + EDGE, view.bottom - EDGE]
      const y = held.current?.y
      if (lists && y !== undefined) {
        if (y < top && lists.top < top) page.scrollTop += (y - top) / 8
        else if (y > bottom && lists.bottom > bottom) page.scrollTop += (y - bottom) / 8
      }
      if (page.scrollTop !== last) keepUp()
      last = page.scrollTop
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [dragging])

  // While one is dragged the order leaves its place open: where it would land, or where it came from.
  const from = drag?.from === 'placed' ? placed.indexOf(drag.id) : Infinity
  const open = drag?.over === 'placed' ? drag.at : drag?.over === null ? from : Infinity
  const row = (id: number, side: Side, i: number) => {
    const taken = drag?.id === id
    const other = drag && side === 'placed' ? i - (i > from ? 1 : 0) : i
    const shift = drag && side === 'placed' && !taken ? ((other >= open ? 1 : 0) - (i > from ? 1 : 0)) * (drag.height + GAP) : 0
    const number = !drag ? i : taken ? open : other + (other >= open ? 1 : 0)
    return (
      <li
        key={id}
        ref={(el) => {
          if (el) rows.current.set(id, el)
          return () => {
            if (rows.current.get(id) === el) rows.current.delete(id)
          }
        }}
        onPointerDown={(e) => onPointerDown(e, side, id)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={letGo}
        style={taken ? { transform: `translate(${drag.x}px, ${drag.y}px)` } : shift ? { transform: `translateY(${shift}px)` } : undefined}
        // (`transition-none`, not nothing: with Reduce motion everything has a very short one, which would show a line
        // for a frame where it was.)
        className={clsx('flex scroll-my-16 items-center', taken && 'relative z-20', drag && !taken ? 'transition-transform duration-150' : 'transition-none')}
      >
        {side === 'placed' && (
          <span
            data-grip
            aria-hidden
            className={clsx('w-7 shrink-0 self-stretch border-y border-transparent py-1.5 pr-2 text-right font-mono text-xs leading-5 text-muted', !disabled && 'cursor-grab touch-none')}
          >
            {number === Infinity ? '' : number + 1}
          </span>
        )}
        <button
          type="button"
          disabled={disabled}
          tabIndex={id === stop(side, side === 'placed' ? placed : waiting) ? 0 : -1}
          aria-describedby={side === 'placed' && !disabled ? keysId : undefined}
          onFocus={() => setAt((a) => ({ ...a, [side]: id }))}
          onKeyDown={(e) => onKeyDown(e, side, id)}
          onClick={(e) => (side === 'waiting' ? add(id) : e.currentTarget.focus())}
          className={clsx(
            'min-w-0 flex-1 rounded-md border px-3 py-1.5 text-left text-sm wrap-anywhere',
            // (A step's code gets a darker chip than usual: the box it sits in is the usual one's colour.)
            steps ? '[&_code]:bg-bg!' : 'font-mono whitespace-pre-wrap',
            // The one you're moving: held, or picked in the order.
            !disabled && (drag ? taken : side === 'placed' && id === picked) ? 'border-accent bg-accent-soft' : 'border-border bg-surface-2',
            !disabled && (taken ? 'cursor-grabbing shadow-lift' : side === 'waiting' ? !drag && 'hover:border-accent' : clsx('cursor-grab', id !== picked && 'hover:border-border-strong')),
          )}
        >
          {steps ? <Markdown className={INLINE}>{textOf(id)}</Markdown> : textOf(id)}
        </button>
      </li>
    )
  }
  const tool = (label: string, key: string, Icon: LucideIcon, act: (id: number) => void, off = false) => (
    <Tip text={<>{label} <kbd>{key}</kbd></>} focusable={false}>
      <button
        type="button"
        aria-label={label}
        tabIndex={-1} // its key does the same, on the line
        disabled={picked === undefined || off}
        onMouseDown={(e) => e.preventDefault()} // the keyboard stays on the line
        onClick={() => picked !== undefined && act(picked)}
        className="grid h-7 w-7 place-items-center rounded-md text-muted enabled:hover:bg-surface-2 enabled:hover:text-text disabled:opacity-40"
      >
        <Icon className="h-4 w-4" />
      </button>
    </Tip>
  )
  const spot = picked === undefined ? -1 : placed.indexOf(picked)
  const orderName = steps ? 'The order they happen in' : 'Your program (in order)'
  return (
    <div
      onClickCapture={(e) => {
        if (noClick.current) e.stopPropagation()
      }}
    >
      <div ref={grid} className="grid gap-4 select-none md:grid-cols-2">
        <div ref={(el) => void (columns.current.waiting = el)} className="min-w-0">
          <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
            <p className="text-sm font-medium text-muted">{steps ? 'Steps (click or drag to add)' : 'Lines (click or drag to add)'}</p>
            {placed.length > 0 && !disabled && (
              <button
                type="button"
                onClick={() => change([], { waiting: 0, placed: undefined }, 0, 'All taken out.')}
                className="flex shrink-0 items-center gap-1 text-xs text-muted hover:text-text"
              >
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
            )}
          </div>
          {waiting.length > 0 && (
            <ul aria-label={`${nouns[0].toUpperCase()}${nouns.slice(1)} to place`} className="flex flex-col gap-1.5">
              {waiting.map((id, i) => row(id, 'waiting', i))}
            </ul>
          )}
          {waiting.length === 0 && <p className="text-sm text-muted">{steps ? 'Every step is placed.' : 'Every line is placed.'}</p>}
        </div>
        <div ref={(el) => void (columns.current.placed = el)} className="min-w-0">
          <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
            <p className="text-sm font-medium text-muted">{orderName}</p>
            {placed.length > 0 && !disabled && (
              <div role="group" aria-label={`Move the ${noun} you're at`} className="flex">
                {tool('Move up', altChord('↑'), ArrowUp, (id) => move(id, spot - 1), spot === 0)}
                {tool('Move down', altChord('↓'), ArrowDown, (id) => move(id, spot + 1), spot === placed.length - 1)}
                {tool('Take out', outKey, X, takeOut)}
              </div>
            )}
          </div>
          <div
            ref={box}
            style={drag?.from === 'waiting' && drag.over === 'placed' && placed.length > 0 ? { paddingBottom: 8 + drag.height + GAP } : undefined}
            className={clsx('min-h-24 rounded-lg border border-dashed p-2 pl-0', drag?.over === 'placed' ? 'border-accent' : 'border-border')}
          >
            {placed.length > 0 ? (
              <ol aria-label={orderName} className="flex flex-col gap-1.5">
                {placed.map((id, i) => row(id, 'placed', i))}
              </ol>
            ) : (
              !disabled && <p className={clsx('py-7 pl-2 text-center text-sm text-muted', drag && 'invisible')}>Drag {nouns} here, or click them.</p>
            )}
          </div>
        </div>
      </div>
      {!disabled && (
        <p id={keysId} className="keys-only mt-3 text-xs text-muted">
          On a {noun}: <kbd>↑</kbd> <kbd>↓</kbd> go to the one above or below, <kbd>{altChord('↑')}</kbd> <kbd>{altChord('↓')}</kbd> move it, <kbd>{outKey}</kbd> takes it out
        </p>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  )
}
