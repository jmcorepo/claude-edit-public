import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { ArchiveRestore, Check, ChevronDown, Maximize2, Play, Redo2, Scissors, Square, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Slider } from "@/components/ui/slider"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EditorLayout } from "@/components/EditorLayout"
import { IconButton, Kbd, PanelHead } from "@/components/bits"
import { Notes, type NotesHandle } from "@/components/Notes"
import { Player } from "@/components/Player"
import { bridge } from "@/agent"
import { api, fmtTime, mediaUrl, plural, round3, toastError } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useShell, useVideoElement, useViewHandle } from "@/shell"
import type { TakeLine } from "@lib/takes.ts"
import type { Bundle, Framing, Word } from "@/types"
import { CutController, RULER_H } from "./cutController"

export function CutTab({ data }: { data: Bundle }) {
  const shell = useShell()
  const video = useVideoElement(mediaUrl(shell.slug, "proxy.mp4", data.proxyAt))
  const [ctrl] = useState(() => new CutController(data, video, { slug: shell.slug, setSaveState: shell.setSaveState, adopt: shell.adopt }))
  useSyncExternalStore(ctrl.subscribe, ctrl.getVersion)
  const notesRef = useRef<NotesHandle>(null)

  useEffect(() => {
    ctrl.start(shell.slug)
    return () => ctrl.destroy()
  }, [ctrl, shell.slug])

  // Hand fresh data from the server to the model (it decides whether to adopt a changed cut).
  useEffect(() => {
    if (data !== ctrl.data) ctrl.update(data)
  }, [data, ctrl])

  const handle = useMemo(
    () => ({
      keys: (e: KeyboardEvent) => {
        if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === "n") {
          notesRef.current?.focus()
          return true
        }
        return ctrl.keys(e)
      },
      flush: () => ctrl.save(),
      isDirty: () => ctrl.dirty,
    }),
    [ctrl],
  )
  useViewHandle(handle)

  useEffect(() => {
    bridge.seek = (t) => {
      ctrl.seek(t)
      ctrl.reveal(t)
    }
    bridge.cutWords = ctrl.cutWords
    bridge.restoreWords = ctrl.restoreWords
    bridge.setPieceBounds = ctrl.setPieceBounds
    return () => {
      bridge.seek = bridge.cutWords = bridge.restoreWords = bridge.setPieceBounds = undefined
    }
  }, [ctrl])

  const total = fmtTime(ctrl.keptDuration)
  const timeLabel = useCallback((t: number) => (ctrl.raw ? `${fmtTime(t)} raw` : `${fmtTime(ctrl.toCut(t))} / ${total}`), [ctrl, total])

  const [centerView, setCenterView] = useState<"transcript" | "takes">("takes")
  const [framing, setFraming] = useState<Framing>(data.video.framing)
  const framingDragging = useRef(false)
  useEffect(() => {
    if (!framingDragging.current) setFraming(data.video.framing)
  }, [data.video.framing])

  const viewer = (
    <Player
      video={video}
      width={data.video.footage.width}
      height={data.video.footage.height}
      source={data.video.source}
      framing={framing}
      timeLabel={timeLabel}
      extras={
        <div className="flex items-center gap-1.5">
          <Checkbox id="play-raw" checked={ctrl.raw} onCheckedChange={(v) => ctrl.setRaw(v === true)} data-testid="play-raw" />
          <Label htmlFor="play-raw" className="text-[12px] font-normal text-muted-foreground" title="Play the removed parts too, to hear what was cut">
            Play raw
          </Label>
        </div>
      }
    />
  )

  const hasSel = Boolean(ctrl.sel || ctrl.wordSel)
  const hasTakes = data.takes.length > 0
  const viewSwitch = hasTakes ? <CenterSwitch view={centerView} onChange={setCenterView} /> : null
  const center =
    hasTakes && centerView === "takes" ? (
      <section aria-labelledby="takes-title" className="flex h-full min-h-0 flex-col">
        <PanelHead id="takes-title" title={viewSwitch}>
          <span className="hidden text-[12px] text-subtle xl:inline">Play each attempt, then keep the one you want. The others are cut.</span>
        </PanelHead>
        <ScrollArea className="min-h-0 flex-1">
          <Takes ctrl={ctrl} lines={data.takes} />
        </ScrollArea>
      </section>
    ) : (
    <section aria-labelledby="transcript-title" className="flex h-full min-h-0 flex-col">
      <PanelHead id="transcript-title" title={viewSwitch ?? "Transcript"}>
        <span className="hidden text-[12px] text-subtle xl:inline">Click a word to jump. Shift-click to select a run.</span>
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="secondary" disabled={!hasSel} onClick={ctrl.cutSelection} data-testid="words-cut">
            <Scissors /> Cut
          </Button>
          <Button size="sm" variant="secondary" disabled={!hasSel} onClick={ctrl.keepSelection} data-testid="words-restore">
            <ArchiveRestore /> Put back
          </Button>
        </div>
      </PanelHead>
      <ScrollArea className="min-h-0 flex-1">
        <Transcript ctrl={ctrl} words={ctrl.words} keptMask={ctrl.words.map((w) => (ctrl.isKept((w.s + w.e) / 2) ? "1" : "0")).join("")} selFrom={ctrl.wordSel?.from ?? -1} selTo={ctrl.wordSel?.to ?? -1} />
      </ScrollArea>
    </section>
    )

  const inspector = (
    <div className="flex h-full min-h-0 flex-col">
      <FramingPanel
        data={data}
        framing={framing}
        onChange={(f) => {
          framingDragging.current = true
          setFraming(f)
        }}
        onCommit={async (f) => {
          framingDragging.current = false
          try {
            shell.adopt(await api<Bundle>("PUT", `/api/videos/${shell.slug}/framing`, f))
          } catch (e) {
            toastError(e)
          }
        }}
      />
      <div className="min-h-0 flex-1 border-t border-border">
        <Notes
          ref={notesRef}
          tab="cut"
          notes={data.notes}
          beats={data.beats}
          getTime={() => video.currentTime}
          formatTime={(t) => fmtTime(ctrl.toCut(t))}
          onSeek={(t) => {
            ctrl.seek(t)
            ctrl.reveal(t)
          }}
        />
      </div>
    </div>
  )

  return <EditorLayout id="cut" viewer={viewer} center={center} inspector={inspector} timeline={<CutTimeline ctrl={ctrl} />} />
}

// ------------------------------------------------------------ takes

function CenterSwitch({ view, onChange }: { view: "transcript" | "takes"; onChange(v: "transcript" | "takes"): void }) {
  return (
    <span role="tablist" aria-label="Transcript or takes" className="inline-flex gap-0.5 rounded-md bg-muted p-0.5">
      {(["takes", "transcript"] as const).map((v) => (
        <button
          key={v}
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          data-testid={`center-${v}`}
          className={cn("rounded px-2 py-0.5 text-[13px] font-medium capitalize", view === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {v}
        </button>
      ))}
    </span>
  )
}

/** Every attempt at each scripted line: play any of them, keep one. */
function Takes({ ctrl, lines }: { ctrl: CutController; lines: TakeLine[] }) {
  return (
    <ol className="flex flex-col divide-y divide-border" data-testid="takes">
      {lines.map((line, n) => {
        const kept = ctrl.keptTakes(line)
        return (
          <li key={line.id} className="px-3 py-3" data-testid={`take-line-${line.id}`}>
            <div className="mb-2 flex items-baseline gap-2">
              <span className="tabular text-[11px] text-subtle">{n + 1}</span>
              <h3 className="text-[13px] font-medium text-foreground">{line.label}</h3>
              <span className="ml-auto shrink-0 text-[11px] text-subtle">
                {plural(line.takes.length, "take")}
                {kept.length === 0 ? " · none kept" : kept.length > 1 ? ` · ${kept.length} kept` : ""}
              </span>
            </div>
            <ul className="flex flex-col gap-1">
              {line.takes.map((t, k) => {
                const isKept = kept.includes(k)
                const playing = ctrl.preview?.line === line.id && ctrl.preview.take === k
                const text = ctrl.words.slice(t.from, t.to + 1).map((w) => w.text).join(" ")
                const secs = ctrl.words[t.to].e - ctrl.words[t.from].s
                return (
                  <li key={k} className={cn("flex items-center gap-2 rounded-md px-1.5 py-1", isKept ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-muted/60")} data-testid={`take-${line.id}-${k + 1}`}>
                    <IconButton label={playing ? "Stop" : `Play take ${k + 1}`} onClick={() => ctrl.playTake(line, k)} data-testid={`take-play-${line.id}-${k + 1}`}>
                      {playing ? <Square /> : <Play />}
                    </IconButton>
                    <span className="tabular w-[64px] shrink-0 whitespace-nowrap text-[12px] text-muted-foreground">
                      {k + 1} · {secs.toFixed(1)}s
                    </span>
                    {/* Wraps rather than truncates: the scroll area sizes its content to the widest line. */}
                    <span className={cn("min-w-0 flex-1 text-[13px] leading-snug", isKept ? "text-foreground" : "text-muted-foreground")}>
                      {text}
                    </span>
                    {isKept ? (
                      <span className="flex shrink-0 items-center gap-1 px-2 text-[12px] font-medium text-primary">
                        <Check className="size-3.5" /> Kept
                      </span>
                    ) : (
                      <Button size="sm" variant="secondary" className="shrink-0" onClick={() => ctrl.keepTake(line, k)} data-testid={`take-keep-${line.id}-${k + 1}`}>
                        Keep
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          </li>
        )
      })}
    </ol>
  )
}

// ------------------------------------------------------------ transcript

const Transcript = memo(function Transcript({ ctrl, words, keptMask, selFrom, selTo }: { ctrl: CutController; words: Word[]; keptMask: string; selFrom: number; selTo: number }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ctrl.wordsBox = box.current
    ctrl.wordEls.length = words.length
  }, [ctrl, words])

  // Roving focus: arrow keys move between words, Enter jumps, Shift+Enter extends the selection.
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const k = Number(target.dataset.k)
    if (!Number.isFinite(k)) return
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault()
      e.stopPropagation()
      const next = Math.min(words.length - 1, Math.max(0, k + (e.key === "ArrowRight" ? 1 : -1)))
      ctrl.wordEls[next]?.focus()
      if (e.shiftKey) ctrl.clickWord(next, true)
    }
  }

  return (
    <div ref={box} className="p-3 text-[14px] leading-7" role="group" aria-label="Transcript words. Click to jump, shift-click to select a run." data-testid="transcript" onKeyDown={onKey}>
      {words.map((w, k) => {
        const prev = words[k - 1]
        const pause = prev && w.s - prev.e > 1.2 ? w.s - prev.e : 0
        const kept = keptMask[k] === "1"
        const selected = k >= selFrom && k <= selTo && selFrom >= 0
        return (
          <span key={k}>
            {pause ? (
              <span className="tabular mx-1 inline-block rounded-sm border border-faint px-1 align-middle text-[10px] leading-4 text-subtle hatch" title={`${pause.toFixed(1)}s pause in the raw footage`}>
                <span className="sr-only">Pause of </span>
                {pause.toFixed(1)}s
              </span>
            ) : null}
            <button
              type="button"
              ref={(el) => {
                ctrl.wordEls[k] = el
              }}
              tabIndex={k === (selFrom >= 0 ? selFrom : 0) ? 0 : -1}
              data-k={k}
              data-testid={`word-${w.i}`}
              data-index={w.i}
              data-kept={kept}
              data-start={w.s}
              data-end={w.e}
              aria-pressed={selected}
              aria-label={`${w.text}${kept ? "" : " (cut)"} at ${fmtTime(w.s)}`}
              onClick={(e) => ctrl.clickWord(k, e.shiftKey)}
              className={cn(
                "rounded-[3px] px-[2px] text-left transition-colors hover:bg-accent focus-visible:outline-2",
                !kept && "text-subtle line-through decoration-subtle/70",
                selected && "bg-blue/25 text-foreground",
                "data-[now=true]:bg-blue data-[now=true]:text-white",
              )}
            >
              {w.text}
            </button>{" "}
          </span>
        )
      })}
    </div>
  )
})

// ------------------------------------------------------------ framing

function FramingPanel({ data, framing, onChange, onCommit }: { data: Bundle; framing: Framing; onChange(f: Framing): void; onCommit(f: Framing): void }) {
  const src = data.video.source
  const shot = data.video.footage
  const ar = shot.width / shot.height
  const wide = src.width / src.height > ar + 0.01
  const tall = src.width / src.height < ar - 0.01
  const zoomed = framing.zoom > 1.001
  const rows: { key: keyof Framing; label: string; min: number; max: number; step: number; enabled: boolean; fmt(v: number): string }[] = [
    { key: "x", label: "Left to right", min: 0, max: 1, step: 0.005, enabled: wide || zoomed, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: "y", label: "Up and down", min: 0, max: 1, step: 0.005, enabled: tall || zoomed, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: "zoom", label: "Zoom", min: 1, max: 2, step: 0.01, enabled: true, fmt: (v) => `${v.toFixed(2)}×` },
  ]
  return (
    <section aria-labelledby="framing-title" className="shrink-0">
      <PanelHead id="framing-title" title="Framing">
        <span className="tabular ml-auto text-[11px] text-subtle">
          {src.width}×{src.height} → {shot.width}×{shot.height}
        </span>
      </PanelHead>
      <div className="flex flex-col gap-3 px-3 py-3">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[96px_1fr_44px] items-center gap-3">
            <span className="text-[12px] text-muted-foreground">{r.label}</span>
            <Slider
              min={r.min}
              max={r.max}
              step={r.step}
              value={[framing[r.key]]}
              disabled={!r.enabled}
              thumbLabel={r.label}
              thumbTestId={`framing-${r.key}`}
              onValueChange={([v]) => onChange({ ...framing, [r.key]: v })}
              onValueCommit={([v]) => onCommit({ ...framing, [r.key]: v })}
            />
            <span className="tabular text-right text-[11px] text-muted-foreground">{r.fmt(framing[r.key])}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

// ------------------------------------------------------------ timeline

function CutTimeline({ ctrl }: { ctrl: CutController }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const overview = useRef<HTMLCanvasElement>(null)
  const [piecesOpen, setPiecesOpen] = useState(false)
  useEffect(() => {
    if (!canvas.current || !overview.current) return
    return ctrl.attachCanvas(canvas.current, overview.current)
  }, [ctrl])

  const n = ctrl.frameSegs.length
  return (
    <section aria-labelledby="timeline-title" className="flex min-h-full flex-col" data-testid="timeline">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1" role="toolbar" aria-label="Timeline tools">
        <h2 id="timeline-title" className="sr-only">
          Timeline
        </h2>
        <IconButton label="Undo" shortcut="⌘Z" onClick={ctrl.doUndo} disabled={!ctrl.undo.length} data-testid="undo">
          <Undo2 />
        </IconButton>
        <IconButton label="Redo" shortcut="⇧⌘Z" onClick={ctrl.doRedo} disabled={!ctrl.redo.length} data-testid="redo">
          <Redo2 />
        </IconButton>
        <Separator orientation="vertical" className="mx-1 h-5" />
        <IconButton label="Cut selection" shortcut="Delete" onClick={ctrl.cutSelection} disabled={!ctrl.sel} data-testid="cut-selection">
          <Scissors />
        </IconButton>
        <IconButton label="Keep selection" shortcut="R" onClick={ctrl.keepSelection} disabled={!ctrl.sel} data-testid="keep-selection">
          <ArchiveRestore />
        </IconButton>
        <Separator orientation="vertical" className="mx-1 h-5" />
        <IconButton label="Zoom out" onClick={() => ctrl.zoomBy(1 / 1.6)} data-testid="zoom-out">
          <ZoomOut />
        </IconButton>
        <IconButton label="Show the whole clip" onClick={ctrl.fit} data-testid="zoom-fit">
          <Maximize2 />
        </IconButton>
        <IconButton label="Zoom in" shortcut="⌘ scroll" onClick={() => ctrl.zoomBy(1.6)} data-testid="zoom-in">
          <ZoomIn />
        </IconButton>
        <Separator orientation="vertical" className="mx-1 h-5" />
        <GoToTime ctrl={ctrl} />
        <span className="tabular ml-auto px-2 text-[11.5px] text-muted-foreground" data-testid="cut-summary" data-kept-seconds={round3(ctrl.keptDuration)} data-pieces={n}>
          Kept {fmtTime(ctrl.keptDuration)} of {fmtTime(ctrl.duration)} · {plural(n, "piece")}
        </span>
        {ctrl.sel ? (
          <span className="tabular px-2 text-[11.5px] text-blue" data-testid="selection" data-start={round3(ctrl.sel.a)} data-end={round3(ctrl.sel.b)}>
            Selected {fmtTime(ctrl.sel.a, 2)}–{fmtTime(ctrl.sel.b, 2)}
          </span>
        ) : null}
      </div>
      <div className="flex min-h-[150px] flex-1">
        <div className="flex w-14 shrink-0 flex-col border-r border-border bg-panel text-[10.5px] text-subtle" aria-hidden="true">
          <div className="tabular flex items-center px-2" style={{ height: RULER_H }}>
            TC
          </div>
          <div className="tabular flex flex-1 items-center border-t border-border px-2">A/V 1</div>
        </div>
        <div className="relative min-w-0 flex-1">
          <canvas
            ref={canvas}
            className="absolute inset-0 size-full touch-none"
            aria-label="Timeline of the raw footage. Bright clips are kept, hatched footage is removed. Use the Pieces list for the same controls."
            role="img"
            data-testid="timeline-canvas"
          />
        </div>
      </div>
      <div className="flex h-5 shrink-0 border-t border-border">
        <div className="w-14 shrink-0 border-r border-border bg-panel" aria-hidden="true" />
        <canvas ref={overview} className="h-full min-w-0 flex-1 touch-none" title="The whole clip. Drag to move the view." aria-hidden="true" />
      </div>
      <Collapsible open={piecesOpen} onOpenChange={setPiecesOpen} className="shrink-0 border-t border-border">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="m-1 text-muted-foreground" data-testid="pieces-toggle" aria-expanded={piecesOpen}>
            <ChevronDown className={cn("transition-transform", !piecesOpen && "-rotate-90")} /> Pieces ({n})
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <PiecesTable ctrl={ctrl} />
        </CollapsibleContent>
      </Collapsible>
    </section>
  )
}

function GoToTime({ ctrl }: { ctrl: CutController }) {
  const [value, setValue] = useState("")
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        const t = Number(value)
        if (value.trim() === "" || !Number.isFinite(t)) return
        ctrl.video.pause()
        ctrl.seek(t)
        ctrl.reveal(t)
      }}
    >
      <Label htmlFor="goto-time" className="text-[12px] font-normal text-muted-foreground">
        Go to
      </Label>
      <Input id="goto-time" type="number" min={0} max={ctrl.duration} step={0.01} value={value} onChange={(e) => setValue(e.target.value)} placeholder="raw s" className="tabular h-7 w-24 text-[12px]" aria-label="Go to time, seconds of raw footage" data-testid="goto-time" />
      <Button type="submit" size="sm" variant="secondary" data-testid="goto-time-go">
        Go
      </Button>
    </form>
  )
}

/** The DOM equivalent of the canvas: every kept piece and removed gap, editable. */
function PiecesTable({ ctrl }: { ctrl: CutController }) {
  const gaps = new Map(ctrl.gaps().map((g) => [g.k, g]))
  const rows: React.ReactNode[] = []
  const gapRow = (k: number) => {
    const g = gaps.get(k)
    if (!g) return
    rows.push(
      <TableRow key={`gap-${k}`} data-testid={`gap-${k}`} data-kept="false" data-start={round3(g.a)} data-end={round3(g.b)} className="text-subtle">
        <TableCell className="tabular">gap</TableCell>
        <TableCell className="tabular">{g.a.toFixed(2)}</TableCell>
        <TableCell className="tabular">{g.b.toFixed(2)}</TableCell>
        <TableCell className="tabular">{(g.b - g.a).toFixed(2)}</TableCell>
        <TableCell className="text-right">
          <Button size="xs" variant="ghost" onClick={() => ctrl.restoreGap(k)} data-testid={`gap-restore-${k}`} aria-label={`Restore the removed footage from ${g.a.toFixed(2)} to ${g.b.toFixed(2)} seconds`}>
            <ArchiveRestore /> Restore gap
          </Button>
        </TableCell>
      </TableRow>,
    )
  }
  ctrl.segments.forEach((s, k) => {
    gapRow(k)
    rows.push(<PieceRow key={`piece-${k}-${s.start}-${s.end}`} ctrl={ctrl} k={k} start={s.start} end={s.end} only={ctrl.segments.length === 1} />)
  })
  gapRow(ctrl.segments.length)
  return (
    <div className="px-2 pb-2">
      <Table data-testid="pieces" aria-label="Kept pieces and removed gaps, in seconds of raw footage">
        <TableHeader>
          <TableRow>
            <TableHead className="w-16">Piece</TableHead>
            <TableHead>Start (s)</TableHead>
            <TableHead>End (s)</TableHead>
            <TableHead>Length</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{rows}</TableBody>
      </Table>
    </div>
  )
}

function PieceRow({ ctrl, k, start, end, only }: { ctrl: CutController; k: number; start: number; end: number; only: boolean }) {
  const [a, setA] = useState(String(round3(start)))
  const [b, setB] = useState(String(round3(end)))
  const apply = () => {
    const s = Number(a)
    const e = Number(b)
    if (s === round3(start) && e === round3(end)) return
    try {
      ctrl.setPieceBounds(k, s, e)
    } catch (err) {
      toastError(err)
      setA(String(round3(start)))
      setB(String(round3(end)))
    }
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault()
      apply()
    }
  }
  return (
    <TableRow data-testid={`piece-${k}`} data-kept="true" data-start={round3(start)} data-end={round3(end)}>
      <TableCell className="tabular">
        <button type="button" className="rounded-sm text-blue hover:underline" onClick={() => (ctrl.seek(start), ctrl.reveal(start))} aria-label={`Go to piece ${k}`} data-testid={`piece-go-${k}`}>
          {k}
        </button>
      </TableCell>
      <TableCell>
        <Input type="number" step={0.01} min={0} max={ctrl.duration} value={a} onChange={(e) => setA(e.target.value)} onBlur={apply} onKeyDown={onKey} aria-label={`Piece ${k} start, seconds`} data-testid={`piece-start-${k}`} className="tabular h-7 w-24 text-[12px]" />
      </TableCell>
      <TableCell>
        <Input type="number" step={0.01} min={0} max={ctrl.duration} value={b} onChange={(e) => setB(e.target.value)} onBlur={apply} onKeyDown={onKey} aria-label={`Piece ${k} end, seconds`} data-testid={`piece-end-${k}`} className="tabular h-7 w-24 text-[12px]" />
      </TableCell>
      <TableCell className="tabular text-muted-foreground">{(end - start).toFixed(2)}</TableCell>
      <TableCell className="text-right">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="xs" variant="ghost" className="hover:text-destructive" disabled={only} onClick={() => ctrl.removePiece(k)} data-testid={`piece-remove-${k}`} aria-label={`Remove piece ${k}`}>
              <Trash2 /> Remove
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Cut this whole piece <Kbd>Delete</Kbd>
          </TooltipContent>
        </Tooltip>
      </TableCell>
    </TableRow>
  )
}
