// The Cut tab's model and timeline canvas, ported from the old cut.js.
// Edits are made to loose source-time segments and saved to cuts.json; the
// same frame-snapping the renderer uses decides what plays back here.

import { toast } from "sonner"
import { addInterval, cutFrames, cutToSrc, frameToTime, normalizeSegments, parseFps, snapSegments, srcToCut, subtractInterval, type Fps, type FrameSeg, type Segment } from "@lib/timeline.ts"
import { chooseTake, keptTakes, TAKE_DEFAULTS, type TakeLine } from "@lib/takes.ts"
import { api, errorText, fmtTime } from "@/lib/api"
import type { Bundle, Word } from "@/types"

const MIN_PIECE = 0.04
const EDGE_GRAB = 6 // px either side of a cut that grabs it
export const RULER_H = 24

interface Peaks {
  hop: number
  db: number[]
}

type Drag = { edge: { k: number; side: "start" | "end" }; before: Segment[]; moved: boolean } | { select: true; x0: number; t0: number; moved: boolean }

interface Hooks {
  slug: string
  setSaveState(text: string): void
  adopt(data: Bundle): void
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export class CutController {
  data: Bundle
  readonly duration: number
  readonly fps: Fps
  words: Word[]
  segments: Segment[]
  frameSegs: FrameSeg[] = []
  play: { start: number; end: number }[] = []
  undo: Segment[][] = []
  redo: Segment[][] = []
  dirty = false
  sel: { a: number; b: number } | null = null
  wordSel: { anchor: number; from: number; to: number } | null = null
  raw = false
  /** A take playing on its own, cuts ignored, until its end: which line and take, and its span in source seconds. */
  preview: { line: string; take: number; start: number; end: number } | null = null
  view = { t0: 0, pps: 40 }
  version = 0

  private saving: Promise<void> | null = null
  private saveTimer = 0
  private rev = 0
  private peaks: Peaks | null = null
  private serverSegs: string
  private listeners = new Set<() => void>()
  private destroyed = false
  private lastWord = -1
  private lastDrawnT = -1
  wordEls: (HTMLElement | null)[] = []
  wordsBox: HTMLElement | null = null

  // canvas
  private canvas: HTMLCanvasElement | null = null
  private overview: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private octx: CanvasRenderingContext2D | null = null
  private cw = 0
  private chh = 0
  private hover: { k: number; side: "start" | "end" } | null = null
  private drag: Drag | null = null
  private colors: Record<string, string> | null = null
  private cleanups: (() => void)[] = []

  readonly video: HTMLVideoElement
  private hooks: Hooks

  constructor(data: Bundle, video: HTMLVideoElement, hooks: Hooks) {
    this.data = data
    this.video = video
    this.hooks = hooks
    this.duration = data.video.source.duration
    this.fps = parseFps(data.video.fps)
    this.words = data.words
    this.segments = structuredClone(data.cuts?.segments ?? [])
    this.serverSegs = JSON.stringify(data.cuts?.segments ?? [])
    this.compute()
  }

  // ------------------------------------------------------------ subscription

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getVersion = () => this.version
  private emit() {
    this.version++
    for (const fn of this.listeners) fn()
  }

  // ------------------------------------------------------------ model

  toCut = (t: number) => srcToCut(t, this.frameSegs, this.fps, { clamp: true }) ?? 0
  get keptDuration() {
    return frameToTime(cutFrames(this.frameSegs), this.fps)
  }
  isKept = (t: number) => this.play.some((s) => t >= s.start && t < s.end)

  private compute() {
    this.frameSegs = snapSegments(this.segments, this.fps, this.duration)
    this.play = this.frameSegs.map((s) => ({ start: frameToTime(s.a, this.fps), end: frameToTime(s.b, this.fps) }))
  }

  recompute() {
    this.compute()
    this.emit()
    this.draw()
  }

  commit(next: Segment[], { record = true } = {}) {
    const cleaned = normalizeSegments(next, this.duration).filter((s) => s.end - s.start >= MIN_PIECE / 2)
    if (!cleaned.length) {
      toast.error("That would cut everything. Keep at least one piece.")
      return false
    }
    if (record) {
      this.undo.push(structuredClone(this.segments))
      if (this.undo.length > 200) this.undo.shift()
      this.redo.length = 0
    }
    this.segments = cleaned
    this.scheduleSave()
    this.recompute()
    return true
  }

  private scheduleSave() {
    this.dirty = true
    this.rev++
    this.hooks.setSaveState("Saving…")
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save().catch(() => {}), 600)
  }

  save = async (): Promise<void> => {
    clearTimeout(this.saveTimer)
    if (!this.dirty) return this.saving ?? undefined
    const mine = this.rev
    this.saving = (async () => {
      try {
        const fresh = await api<Bundle>("PUT", `/api/videos/${this.hooks.slug}/cuts`, { segments: this.segments })
        if (mine === this.rev) {
          // Nothing changed while the save was in flight; this is now the truth on disk.
          this.dirty = false
          this.data = fresh
          this.serverSegs = JSON.stringify(fresh.cuts?.segments ?? [])
          this.hooks.adopt(fresh)
          this.hooks.setSaveState("Saved")
        } else {
          // A newer edit landed while saving: save again rather than adopt a stale answer.
          this.saving = null
          await this.save()
        }
      } catch (e) {
        this.hooks.setSaveState("Not saved")
        toast.error(`Could not save the cut: ${errorText(e)}`)
        throw e
      } finally {
        this.saving = null
      }
    })()
    return this.saving
  }

  doUndo = () => {
    const prev = this.undo.pop()
    if (!prev) return
    this.redo.push(structuredClone(this.segments))
    this.segments = prev
    this.scheduleSave()
    this.recompute()
  }

  doRedo = () => {
    const next = this.redo.pop()
    if (!next) return
    this.undo.push(structuredClone(this.segments))
    this.segments = next
    this.scheduleSave()
    this.recompute()
  }

  private selectionRange(forRestore: boolean) {
    const { words, duration, wordSel } = this
    if (wordSel) {
      const a = words[wordSel.from]
      const b = words[wordSel.to]
      if (!forRestore) return { a: a.s - 0.01, b: b.e + 0.01 }
      const before = words[wordSel.from - 1]
      const after = words[wordSel.to + 1]
      return { a: Math.max(a.s - 0.07, before ? before.e : 0), b: Math.min(b.e + 0.13, after ? Math.max(after.s, b.e) : duration) }
    }
    return this.sel
  }

  cutSelection = () => {
    const r = this.selectionRange(false)
    if (!r) return
    this.commit(subtractInterval(this.segments, r.a, r.b))
    this.clearSelection()
  }

  keepSelection = () => {
    const r = this.selectionRange(true)
    if (!r) return
    this.commit(addInterval(this.segments, Math.max(0, r.a), Math.min(this.duration, r.b)))
    this.clearSelection()
  }

  clearSelection = () => {
    this.sel = null
    this.wordSel = null
    this.recompute()
  }

  private checkWords(from: number, to: number) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to >= this.words.length || from > to) throw new Error(`word indexes must run from 0 to ${this.words.length - 1}, with from <= to`)
  }

  cutWords = (from: number, to: number) => {
    this.checkWords(from, to)
    this.wordSel = { anchor: from, from, to }
    this.cutSelection()
  }

  restoreWords = (from: number, to: number) => {
    this.checkWords(from, to)
    this.wordSel = { anchor: from, from, to }
    this.keepSelection()
  }

  setPieceBounds = (k: number, start: number, end: number) => {
    const s = this.segments[k]
    if (!s) throw new Error(`there is no piece ${k}; pieces run from 0 to ${this.segments.length - 1}`)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < MIN_PIECE) throw new Error("a piece needs a start before its end")
    const next = structuredClone(this.segments)
    next[k] = { start: Math.max(0, start), end: Math.min(this.duration, end) }
    this.commit(next)
  }

  removePiece = (k: number) => {
    const s = this.segments[k]
    if (s) this.commit(subtractInterval(this.segments, s.start, s.end))
  }

  /** Put back the removed footage before piece k (k = segments.length means after the last piece). */
  restoreGap = (k: number) => {
    const a = k === 0 ? 0 : this.segments[k - 1].end
    const b = k >= this.segments.length ? this.duration : this.segments[k].start
    if (b > a) this.commit(addInterval(this.segments, a, b))
  }

  /** The removed ranges, each with the index of the piece after it. */
  gaps(): { k: number; a: number; b: number }[] {
    const out: { k: number; a: number; b: number }[] = []
    let prev = 0
    this.segments.forEach((s, k) => {
      if (s.start - prev > 0.001) out.push({ k, a: prev, b: s.start })
      prev = s.end
    })
    if (this.duration - prev > 0.001) out.push({ k: this.segments.length, a: prev, b: this.duration })
    return out
  }

  // ------------------------------------------------------------ takes

  /** Which takes of a line the current cut keeps. */
  keptTakes = (line: TakeLine) => keptTakes(line, (i) => this.isKept((this.words[i].s + this.words[i].e) / 2))

  /** Play one take on its own, removed or not, and stop at its end. Again on the same take stops it. */
  playTake = (line: TakeLine, k: number) => {
    const t = line.takes[k]
    if (!t) return
    if (this.preview?.line === line.id && this.preview.take === k) {
      this.video.pause()
      return
    }
    const start = Math.max(0, this.words[t.from].s - 0.15)
    this.preview = { line: line.id, take: k, start, end: Math.min(this.duration, this.words[t.to].e + 0.3) }
    this.seek(start)
    this.reveal(start)
    this.video.play().catch(() => {})
    this.emit()
  }

  /** Keep take k of a line: the line's other takes are cut and this one goes back in, as one undoable edit. */
  keepTake = (line: TakeLine, k: number) => {
    const words = this.words.map((w) => ({ start: w.s, end: w.e }))
    return this.commit(chooseTake(this.segments, words, line, k, { ...TAKE_DEFAULTS, duration: this.duration }))
  }

  // ------------------------------------------------------------ words

  clickWord(k: number, shift: boolean) {
    if (shift && this.wordSel) {
      const anchor = this.wordSel.anchor
      this.wordSel = { anchor, from: Math.min(anchor, k), to: Math.max(anchor, k) }
    } else {
      this.wordSel = { anchor: k, from: k, to: k }
      this.seek(this.words[k].s)
    }
    this.sel = { a: this.words[this.wordSel.from].s, b: this.words[this.wordSel.to].e }
    this.recompute()
  }

  private wordAt(t: number) {
    const { words } = this
    let lo = 0
    let hi = words.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (words[mid].s <= t) {
        found = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return found >= 0 && t <= words[found].e + 0.15 ? found : -1
  }

  private highlightWord(t: number) {
    const k = this.wordAt(t)
    if (k === this.lastWord) return
    if (this.lastWord >= 0) this.wordEls[this.lastWord]?.removeAttribute("data-now")
    const el = k >= 0 ? this.wordEls[k] : null
    if (el) {
      el.setAttribute("data-now", "true")
      if (!this.video.paused) el.scrollIntoView({ block: "nearest" })
    }
    this.wordsBox?.setAttribute("data-current-word", String(k))
    this.lastWord = k
  }

  // ------------------------------------------------------------ playback

  seek = (t: number) => {
    this.video.currentTime = Math.min(Math.max(0, t), this.duration - 0.01)
  }

  setRaw(on: boolean) {
    this.raw = on
    this.emit()
  }

  toggle = () => {
    if (this.video.paused) this.video.play().catch(() => {})
    else this.video.pause()
  }

  private onPlay = () => {
    const { play, video } = this
    if (this.raw || this.preview || !play.length) return
    const t = video.currentTime
    if (t >= play[play.length - 1].end - 0.03) this.seek(play[0].start)
    else if (!this.isKept(t)) {
      const next = play.find((s) => s.start > t)
      if (next) this.seek(next.start)
    }
  }

  private loop = () => {
    if (this.destroyed) return
    const { video, play } = this
    if (this.preview && !video.paused && video.currentTime >= this.preview.end) video.pause()
    else if (!video.paused && !video.seeking && !this.raw && !this.preview && play.length) {
      const t = video.currentTime
      // Jump a frame early: by the time the seek lands, the removed part has not been shown.
      const i = play.findIndex((s) => t < s.end - 0.03)
      if (i < 0) video.pause()
      else if (t < play[i].start - 0.02) this.seek(play[i].start)
    }
    this.tick()
    requestAnimationFrame(this.loop)
  }

  private tick() {
    const t = this.video.currentTime
    if (t === this.lastDrawnT) return
    this.lastDrawnT = t
    this.highlightWord(t)
    if (!this.video.paused) {
      const x = (t - this.view.t0) * this.view.pps
      if (x > this.cw - 40 || x < 0) this.view.t0 = this.clampT0(t - 60 / this.view.pps)
    }
    this.draw()
  }

  // ------------------------------------------------------------ outside changes

  update(fresh: Bundle) {
    const wordsChanged = fresh.words.length !== this.words.length || fresh.words.some((w, k) => w.text !== this.words[k].text || w.s !== this.words[k].s)
    this.data = fresh
    if (wordsChanged) {
      this.words = fresh.words
      this.lastWord = -1
    }
    const disk = JSON.stringify(fresh.cuts?.segments ?? [])
    if (disk !== this.serverSegs) {
      this.serverSegs = disk
      if (!this.dirty && !this.drag && fresh.cuts && disk !== JSON.stringify(this.segments)) {
        // The cut was changed outside the page (Claude dropped a retake, say).
        this.undo.push(structuredClone(this.segments))
        this.redo.length = 0
        this.segments = structuredClone(fresh.cuts.segments)
      }
    }
    this.recompute()
  }

  // ------------------------------------------------------------ keys

  keys = (e: KeyboardEvent): boolean => {
    const mod = e.metaKey || e.ctrlKey
    const key = e.key.toLowerCase()
    if (e.key === " ") return this.toggle(), true
    if (mod && key === "z") return (e.shiftKey ? this.doRedo() : this.doUndo()), true
    if (mod) return false
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const step = e.shiftKey ? 1 : frameToTime(1, this.fps)
      this.video.pause()
      this.seek(this.video.currentTime + (e.key === "ArrowRight" ? step : -step))
      return true
    }
    if (e.key === "Backspace" || e.key === "Delete") return this.cutSelection(), true
    if (key === "r") return this.keepSelection(), true
    if (e.key === "Escape") return this.clearSelection(), true
    if (e.key === "Home") return this.seek(this.play[0]?.start ?? 0), true
    return false
  }

  // ------------------------------------------------------------ lifecycle

  start(slug: string) {
    const { video } = this
    video.addEventListener("play", this.onPlay)
    const onMeta = () => {
      if (this.play.length && video.currentTime < 0.01) this.seek(this.play[0].start)
    }
    const onSeeked = () => {
      this.lastDrawnT = -1
      this.tick()
    }
    // A take preview ends when playback stops, however it stops.
    const onPause = () => {
      if (!this.preview) return
      this.preview = null
      this.emit()
    }
    video.addEventListener("loadedmetadata", onMeta)
    video.addEventListener("seeked", onSeeked)
    video.addEventListener("pause", onPause)
    this.cleanups.push(() => {
      video.removeEventListener("pause", onPause)
      video.removeEventListener("play", this.onPlay)
      video.removeEventListener("loadedmetadata", onMeta)
      video.removeEventListener("seeked", onSeeked)
    })
    api<Peaks>("GET", `/api/videos/${slug}/peaks`)
      .then((p) => {
        this.peaks = p
        this.draw()
      })
      .catch((e) => toast.error(`Could not load the waveform: ${errorText(e)}`))
    requestAnimationFrame(this.loop)
  }

  destroy() {
    this.destroyed = true
    clearTimeout(this.saveTimer)
    if (this.dirty) this.save().catch(() => {})
    for (const fn of this.cleanups) fn()
  }

  // ------------------------------------------------------------ timeline canvas

  private clampT0 = (t0: number) => Math.min(Math.max(0, t0), Math.max(0, this.duration - this.cw / this.view.pps))
  private minPps = () => (this.cw ? this.cw / this.duration : 1)
  private xOf = (t: number) => (t - this.view.t0) * this.view.pps
  private tOf = (x: number) => this.view.t0 + x / this.view.pps

  attachCanvas(canvas: HTMLCanvasElement, overview: HTMLCanvasElement) {
    this.canvas = canvas
    this.overview = overview
    this.ctx = canvas.getContext("2d")
    this.octx = overview.getContext("2d")
    const ro = new ResizeObserver(() => this.resize())
    ro.observe(canvas)
    ro.observe(overview)
    let first = true
    const fitOnce = () => {
      this.resize()
      if (first && this.cw) {
        first = false
        this.fit()
      }
    }
    requestAnimationFrame(fitOnce)

    const local = (e: PointerEvent | MouseEvent | WheelEvent) => e.clientX - canvas.getBoundingClientRect().left
    const localY = (e: PointerEvent | MouseEvent) => e.clientY - canvas.getBoundingClientRect().top

    const onMove = (e: PointerEvent) => {
      const x = local(e)
      const drag = this.drag
      if (!drag) {
        const h = localY(e) > RULER_H ? this.edgeAt(x) : null
        if (JSON.stringify(h) !== JSON.stringify(this.hover)) {
          this.hover = h
          canvas.style.cursor = h ? "ew-resize" : "default"
          this.draw()
        }
        return
      }
      if ("edge" in drag) {
        const { k, side } = drag.edge
        const s = this.segments[k]
        const prev = this.segments[k - 1]
        const next = this.segments[k + 1]
        const t = this.tOf(x)
        if (side === "start") s.start = Math.min(Math.max(t, prev ? prev.end : 0), s.end - MIN_PIECE)
        else s.end = Math.max(Math.min(t, next ? next.start : this.duration), s.start + MIN_PIECE)
        drag.moved = true
        // Show the frame at the cut while dragging.
        const at = side === "start" ? s.start : Math.max(s.start, s.end - 0.03)
        if (Math.abs(this.video.currentTime - at) > 0.01) this.seek(at)
        this.recompute()
      } else {
        if (Math.abs(x - drag.x0) > 4) drag.moved = true
        if (drag.moved) {
          const a = Math.max(0, Math.min(drag.t0, this.tOf(x)))
          const b = Math.min(this.duration, Math.max(drag.t0, this.tOf(x)))
          this.sel = { a, b }
          this.wordSel = null
          this.recompute()
        }
      }
    }

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const x = local(e)
      canvas.setPointerCapture(e.pointerId)
      if (!this.video.paused) this.video.pause()
      const edge = localY(e) > RULER_H ? this.edgeAt(x) : null
      this.drag = edge ? { edge, before: structuredClone(this.segments), moved: false } : { select: true, x0: x, t0: this.tOf(x), moved: false }
    }

    const endDrag = (e: PointerEvent) => {
      const d = this.drag
      if (!d) return
      this.drag = null
      if ("edge" in d) {
        if (d.moved) {
          const { k, side } = d.edge
          const point = side === "start" ? this.segments[k].start : this.segments[k].end
          this.undo.push(d.before)
          this.redo.length = 0
          this.commit(this.segments, { record: false })
          // Park a second before the edit so Space plays across the new cut.
          const beforeCut = Math.max(0, this.toCut(point) - 1)
          this.seek(cutToSrc(beforeCut, this.frameSegs, this.fps))
        }
      } else if (!d.moved) {
        const t = Math.min(this.duration, Math.max(0, d.t0))
        this.seek(t)
        this.wordSel = null
        const inKept = this.segments.some((s) => t >= s.start && t < s.end)
        if (inKept || e.type === "pointercancel") this.sel = null
        else {
          // A click on removed footage selects that whole gap.
          const prev = [...this.segments].reverse().find((s) => s.end <= t)
          const next = this.segments.find((s) => s.start > t)
          this.sel = { a: prev ? prev.end : 0, b: next ? next.start : this.duration }
        }
        this.recompute()
      }
    }

    const onLeave = () => {
      if (!this.drag && this.hover) {
        this.hover = null
        canvas.style.cursor = "default"
        this.draw()
      }
    }

    const onDbl = (e: MouseEvent) => {
      const t = this.tOf(local(e))
      if (this.segments.some((s) => t >= s.start && t < s.end)) return
      const prev = [...this.segments].reverse().find((s) => s.end <= t)
      const next = this.segments.find((s) => s.start > t)
      this.commit(addInterval(this.segments, prev ? prev.end : 0, next ? next.start : this.duration))
      this.clearSelection()
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(-e.deltaY * 0.01), local(e))
      else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
        this.view.t0 = this.clampT0(this.view.t0 + delta / this.view.pps)
        this.draw()
      }
    }

    let panning = false
    const panTo = (e: PointerEvent) => {
      const r = overview.getBoundingClientRect()
      const t = ((e.clientX - r.left) / r.width) * this.duration
      this.view.t0 = this.clampT0(t - this.cw / this.view.pps / 2)
      this.draw()
    }
    const oDown = (e: PointerEvent) => {
      panning = true
      overview.setPointerCapture(e.pointerId)
      panTo(e)
    }
    const oMove = (e: PointerEvent) => panning && panTo(e)
    const oUp = () => (panning = false)

    canvas.addEventListener("pointermove", onMove)
    canvas.addEventListener("pointerdown", onDown)
    canvas.addEventListener("pointerup", endDrag)
    canvas.addEventListener("pointercancel", endDrag)
    canvas.addEventListener("pointerleave", onLeave)
    canvas.addEventListener("dblclick", onDbl)
    canvas.addEventListener("wheel", onWheel, { passive: false })
    overview.addEventListener("pointerdown", oDown)
    overview.addEventListener("pointermove", oMove)
    overview.addEventListener("pointerup", oUp)
    overview.addEventListener("pointercancel", oUp)

    return () => {
      ro.disconnect()
      canvas.removeEventListener("pointermove", onMove)
      canvas.removeEventListener("pointerdown", onDown)
      canvas.removeEventListener("pointerup", endDrag)
      canvas.removeEventListener("pointercancel", endDrag)
      canvas.removeEventListener("pointerleave", onLeave)
      canvas.removeEventListener("dblclick", onDbl)
      canvas.removeEventListener("wheel", onWheel)
      overview.removeEventListener("pointerdown", oDown)
      overview.removeEventListener("pointermove", oMove)
      overview.removeEventListener("pointerup", oUp)
      overview.removeEventListener("pointercancel", oUp)
      this.canvas = this.overview = null
      this.ctx = this.octx = null
    }
  }

  private resize() {
    const { canvas, overview, ctx, octx } = this
    if (!canvas || !overview || !ctx || !octx) return
    const dpr = window.devicePixelRatio || 1
    this.cw = canvas.clientWidth
    this.chh = canvas.clientHeight
    canvas.width = Math.round(this.cw * dpr)
    canvas.height = Math.round(this.chh * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    overview.width = Math.round(overview.clientWidth * dpr)
    overview.height = Math.round(overview.clientHeight * dpr)
    octx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.view.pps = Math.max(this.view.pps, this.minPps())
    this.view.t0 = this.clampT0(this.view.t0)
    this.colors = {
      bed: cssVar("--tl-bed"),
      hatch: cssVar("--tl-hatch"),
      piece: cssVar("--tl-piece"),
      pieceEdge: cssVar("--tl-piece-edge"),
      wave: cssVar("--tl-wave"),
      waveOff: cssVar("--tl-wave-off"),
      ruler: cssVar("--tl-ruler"),
      tick: cssVar("--tl-tick"),
      text: cssVar("--tl-text"),
      word: cssVar("--tl-word"),
      wordOff: cssVar("--tl-word-off"),
      accent: cssVar("--tl-accent"),
      select: cssVar("--tl-select"),
      mono: cssVar("--font-mono") || "monospace",
      sans: cssVar("--font-sans") || "sans-serif",
    }
    this.draw()
  }

  fit = () => {
    this.view.pps = this.minPps()
    this.view.t0 = 0
    this.draw()
    this.emit()
  }

  zoomBy = (factor: number, anchorX = this.cw / 2) => {
    const t = this.tOf(anchorX)
    this.view.pps = Math.min(600, Math.max(this.minPps(), this.view.pps * factor))
    this.view.t0 = this.clampT0(t - anchorX / this.view.pps)
    this.draw()
    this.emit()
  }

  /** Scroll the view so t is on screen. */
  reveal(t: number) {
    const x = this.xOf(t)
    if (x < 0 || x > this.cw) {
      this.view.t0 = this.clampT0(t - this.cw / this.view.pps / 3)
      this.draw()
    }
  }

  private amp(t0: number, t1: number) {
    const peaks = this.peaks
    if (!peaks) return 0
    const a = Math.max(0, Math.floor(t0 / peaks.hop))
    const b = Math.min(peaks.db.length - 1, Math.max(a, Math.ceil(t1 / peaks.hop)))
    let max = 0
    for (let i = a; i <= b; i++) if (peaks.db[i] > max) max = peaks.db[i]
    // peaks are dB + 90. Map -60 dB..-6 dB onto 0..1, squared so loud and quiet speech look different.
    const level = Math.min(1, Math.max(0, (max - 30) / 54))
    return level * level
  }

  draw = () => {
    const { ctx, colors: c, cw, chh, segments, view, duration } = this
    if (!ctx || !cw || !c) return
    const top = RULER_H
    const trackTop = top + 6
    const trackH = chh - trackTop - 6
    const mid = trackTop + trackH / 2
    ctx.clearRect(0, 0, cw, chh)

    // Track bed with the removed footage hatched.
    ctx.fillStyle = c.bed
    ctx.fillRect(0, top, cw, chh - top)
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, trackTop, cw, trackH)
    ctx.clip()
    ctx.strokeStyle = c.hatch
    ctx.lineWidth = 1
    for (let x = -trackH - ((view.t0 * view.pps) % 8); x < cw; x += 8) {
      ctx.beginPath()
      ctx.moveTo(x, trackTop + trackH)
      ctx.lineTo(x + trackH, trackTop)
      ctx.stroke()
    }
    ctx.restore()

    // Kept pieces: clips on the track.
    for (const s of segments) {
      const x0 = this.xOf(s.start)
      const x1 = this.xOf(s.end)
      if (x1 < 0 || x0 > cw) continue
      ctx.fillStyle = c.piece
      roundRect(ctx, x0 + 0.5, trackTop + 0.5, Math.max(1, x1 - x0 - 1), trackH - 1, 4)
      ctx.fill()
      ctx.strokeStyle = c.pieceEdge
      ctx.lineWidth = 1
      ctx.stroke()
    }

    // Waveform, one bar per pixel.
    for (let x = 0; x < cw; x++) {
      const t = this.tOf(x)
      if (t < 0 || t > duration) continue
      const a = this.amp(t, t + 1 / view.pps)
      if (a <= 0.01) continue
      const kept = segments.some((s) => t >= s.start && t < s.end)
      ctx.fillStyle = kept ? c.wave : c.waveOff
      const h = Math.max(1, a * (trackH - 22))
      ctx.fillRect(x, mid + 6 - h / 2, 1, h)
    }

    // Words, once there is room for them.
    if (view.pps >= 70) {
      ctx.font = `500 11px ${c.sans}`
      ctx.textBaseline = "top"
      for (const w of this.words) {
        const x = this.xOf(w.s)
        if (x > cw) break
        if (this.xOf(w.e) < 0) continue
        const m = (w.s + w.e) / 2
        const kept = segments.some((s) => m >= s.start && m < s.end)
        ctx.fillStyle = kept ? c.word : c.wordOff
        ctx.fillText(w.text, x + 3, trackTop + 5, Math.max(8, (w.e - w.s) * view.pps - 3))
      }
    }

    // Selection.
    const sel = this.sel
    if (sel) {
      ctx.fillStyle = c.select
      ctx.fillRect(this.xOf(sel.a), trackTop, (sel.b - sel.a) * view.pps, trackH)
      ctx.fillStyle = c.accent
      ctx.fillRect(this.xOf(sel.a), trackTop, 1, trackH)
      ctx.fillRect(this.xOf(sel.b), trackTop, 1, trackH)
    }

    // The edge being hovered or dragged.
    const drag = this.drag
    const edge = (drag && "edge" in drag ? drag.edge : null) ?? this.hover
    if (edge) {
      const s = segments[edge.k]
      if (s) {
        ctx.fillStyle = c.accent
        ctx.fillRect(this.xOf(edge.side === "start" ? s.start : s.end) - 1.5, trackTop - 2, 3, trackH + 4)
      }
    }

    // Ruler.
    ctx.fillStyle = c.ruler
    ctx.fillRect(0, 0, cw, top)
    ctx.fillStyle = c.tick
    ctx.fillRect(0, top - 1, cw, 1)
    ctx.font = `400 10.5px ${c.mono}`
    ctx.textBaseline = "middle"
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300].find((s) => s * view.pps >= 70) ?? 600
    const minor = step / 5
    for (let t = Math.floor(view.t0 / minor) * minor; t < this.tOf(cw); t += minor) {
      const x = this.xOf(t)
      if (x < -1) continue
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6
      ctx.fillStyle = c.tick
      ctx.fillRect(Math.round(x), major ? top - 9 : top - 4, 1, major ? 9 : 4)
      if (major) {
        ctx.fillStyle = c.text
        ctx.fillText(fmtTime(t, step < 1 ? 1 : 0), x + 4, top / 2 - 2)
      }
    }

    // Playhead.
    const px = this.xOf(this.video.currentTime)
    if (px >= -1 && px <= cw + 1) {
      ctx.fillStyle = c.accent
      ctx.fillRect(Math.round(px) - 0.5, 0, 1.5, chh)
      ctx.beginPath()
      ctx.moveTo(px - 5, 0)
      ctx.lineTo(px + 5, 0)
      ctx.lineTo(px + 5, 6)
      ctx.lineTo(px, 11)
      ctx.lineTo(px - 5, 6)
      ctx.closePath()
      ctx.fill()
    }

    this.drawOverview()
  }

  private drawOverview() {
    const { overview, octx, colors: c, duration } = this
    if (!overview || !octx || !c) return
    const w = overview.clientWidth
    const h = overview.clientHeight
    if (!w) return
    octx.clearRect(0, 0, w, h)
    octx.fillStyle = c.bed
    octx.fillRect(0, 0, w, h)
    octx.fillStyle = c.pieceEdge
    for (const s of this.segments) octx.fillRect((s.start / duration) * w, 4, Math.max(1, ((s.end - s.start) / duration) * w), h - 8)
    const vx = (this.view.t0 / duration) * w
    const vw = Math.min(w, (this.cw / this.view.pps / duration) * w)
    octx.strokeStyle = c.text
    octx.lineWidth = 1
    octx.strokeRect(vx + 0.5, 0.5, Math.max(4, vw - 1), h - 1)
    octx.fillStyle = c.accent
    octx.fillRect((this.video.currentTime / duration) * w, 0, 1.5, h)
  }

  private edgeAt(x: number) {
    let best: { k: number; side: "start" | "end"; d: number } | null = null
    for (let k = 0; k < this.segments.length; k++) {
      for (const side of ["start", "end"] as const) {
        const d = Math.abs(this.xOf(this.segments[k][side]) - x)
        if (d <= EDGE_GRAB && (!best || d < best.d)) best = { k, side, d }
      }
    }
    return best && { k: best.k, side: best.side }
  }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  c.beginPath()
  c.moveTo(x + rr, y)
  c.arcTo(x + w, y, x + w, y + h, rr)
  c.arcTo(x + w, y + h, x, y + h, rr)
  c.arcTo(x, y + h, x, y, rr)
  c.arcTo(x, y, x + w, y, rr)
  c.closePath()
}
