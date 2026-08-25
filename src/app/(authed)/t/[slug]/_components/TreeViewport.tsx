'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { computeFrame, MIN_SCALE, MAX_SCALE } from '@/lib/domain/tree-layout'
import styles from './TreeViewport.module.css'

const STEP = 0.2
/** Pixels of movement before a press counts as a pan rather than a tap. */
const DRAG_THRESHOLD = 5

/** Whether JS is running never changes after hydration, so there is nothing to
 *  subscribe to — this exists only to satisfy useSyncExternalStore's shape. */
const subscribeNever = () => () => {}

/**
 * Wraps the server-rendered chart and adds drag-to-pan and zoom.
 *
 * The server has already drawn the whole chart; this only transforms it, which
 * is why it takes `children` opaquely and imports nothing from the query or
 * layout layers. It is an enhancement, never the thing that makes the page
 * work: with JavaScript off the viewport is a plain `overflow: auto` scroll
 * container and the chart is fully drawn and fully reachable.
 */
export function TreeViewport({
  children, minScale = MIN_SCALE,
}: {
  children: React.ReactNode
  /** Overrides how far out this chart may zoom. The whole-family view passes a
   *  lower floor than the focused one: it cannot fit hundreds of people at a
   *  size where names are legible, and the fitted view there is meant to show
   *  the shape of the family rather than read it. */
  minScale?: number
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  // The controls only do anything once this component is running. Rendering
  // them on the server would put three dead buttons on the no-JS page, beside a
  // chart that is perfectly usable by scrolling — offering a control that
  // cannot work is worse than offering none.
  //
  // useSyncExternalStore rather than an effect: it returns the server snapshot
  // (false) during render and the client one (true) after hydration, in one
  // step, with no setState-inside-an-effect and no cascading render.
  const ready = useSyncExternalStore(subscribeNever, () => true, () => false)

  // Pointer bookkeeping. Refs, not state: these change on every pointer event
  // and must not drive a render.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinchStart = useRef<{ dist: number; scale: number } | null>(null)
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  const clamp = (s: number) => Math.min(MAX_SCALE, Math.max(minScale, s))

  // `.content`'s transform-origin is its own top-left corner, so a bare
  // setScale() zooms from there — whatever was at the viewport's centre (or
  // under the cursor, or between two pinching fingers) drifts toward the
  // bottom-right as scale grows, because that corner is the one point that
  // does NOT move. Keeping `point` (in viewport-local screen coordinates)
  // visually fixed means solving for the offset that keeps whatever content
  // point is currently under it in the same screen place after the scale
  // change, not just picking a new scale and leaving the old offset in place.
  const zoomAround = (point: { x: number; y: number }, targetScale: number) => {
    const next = clamp(targetScale)
    const ratio = next / scale
    setOffset({
      x: point.x - (point.x - offset.x) * ratio,
      y: point.y - (point.y - offset.y) * ratio,
    })
    setScale(next)
  }

  const viewportCenter = () => {
    const viewport = viewportRef.current
    return { x: (viewport?.clientWidth ?? 0) / 2, y: (viewport?.clientHeight ?? 0) / 2 }
  }

  /** Client (page) coordinates to viewport-local ones — `offset`/`zoomAround`'s
   *  `point` are both relative to the viewport's own top-left, not the page's. */
  const toViewportLocal = (clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) }
  }

  /** Put the viewport where computeFrame says. The decision lives there, as a
   * pure function, so the branch that matters most — a tree too wide to fit —
   * is covered by a test rather than by hoping someone one day has a family
   * large enough to reach it. All this does is read the two boxes and apply
   * the answer. */
  const frame = useCallback(() => {
    const viewport = viewportRef.current
    const canvas = contentRef.current?.firstElementChild as HTMLElement | null
    if (!viewport || !canvas) return

    const next = computeFrame(
      {
        width: canvas.offsetWidth,
        height: canvas.offsetHeight,
        anchor: {
          x: Number(canvas.dataset.anchorX ?? 0),
          y: Number(canvas.dataset.anchorY ?? 0),
        },
      },
      { width: viewport.clientWidth, height: viewport.clientHeight },
      minScale,
    )
    setScale(next.scale)
    setOffset(next.offset)
  }, [minScale])

  useEffect(() => { frame() }, [frame])

  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 1) {
      // Deliberately NOT capturing the pointer yet, and not yet "dragging".
      // Capturing here retargets every subsequent event to the viewport, so
      // the click never reaches the card underneath and no person in the tree
      // can be opened. Capture is taken lazily, on the first move past
      // DRAG_THRESHOLD — below that the gesture is a tap, and it is left alone.
      dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinchStart.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale }
      setDragging(false)
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointers.current.size === 2 && pinchStart.current) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const midpoint = toViewportLocal((a.x + b.x) / 2, (a.y + b.y) / 2)
      zoomAround(midpoint, pinchStart.current.scale * (dist / pinchStart.current.dist))
      return
    }
    if (!dragStart.current) return
    const dx = e.clientX - dragStart.current.x
    const dy = e.clientY - dragStart.current.y

    // Promote a press into a drag only once it has clearly moved. This is what
    // keeps a tap on a card a tap: a few pixels of tremor between press and
    // release must not turn opening a relative into a pan.
    if (!dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      setDragging(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    setOffset({ x: dragStart.current.ox + dx, y: dragStart.current.oy + dy })
  }

  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinchStart.current = null
    if (pointers.current.size === 0) { setDragging(false); dragStart.current = null }
  }

  // Plain wheel is deliberately left alone: it scrolls the page. Capturing it
  // would trap the reader inside the chart with the summary and the action row
  // below it unreachable.
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    zoomAround(toViewportLocal(e.clientX, e.clientY), scale - e.deltaY * 0.002)
  }

  return (
    <div className={styles.wrap}>
      <div
        ref={viewportRef}
        className={`${styles.viewport} ${dragging ? styles.grabbing : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onWheel={onWheel}
      >
        <div
          ref={contentRef}
          className={styles.content}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        >
          {children}
        </div>
      </div>

      {/* Zoom without a pinch or a scroll wheel — keyboard, switch access, or
          anyone who would simply rather press a button. */}
      {ready && (
      <div className={styles.controls}>
        <button
          type="button" className={styles.control} aria-label="Zoom in"
          onClick={() => zoomAround(viewportCenter(), scale + STEP)}
        >+</button>
        <button
          type="button" className={styles.control} aria-label="Zoom out"
          onClick={() => zoomAround(viewportCenter(), scale - STEP)}
        >&minus;</button>
        <button
          type="button" className={`${styles.control} ${styles.controlWide}`}
          onClick={frame}
        >Fit</button>
      </div>
      )}
    </div>
  )
}
