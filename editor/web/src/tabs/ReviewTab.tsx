import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, Pause, Play, StickyNote, TriangleAlert, Volume2 } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { EditorLayout } from "@/components/EditorLayout"
import { IconButton, PanelHead } from "@/components/bits"
import { Notes, type NotesHandle } from "@/components/Notes"
import { Player } from "@/components/Player"
import { bridge } from "@/agent"
import { api, fileLabel, fmtTime, mediaUrl, plural, round3, toastError } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useFrameLoop, useShell, useVideoElement, useViewHandle } from "@/shell"
import type { Beat, Bundle, SfxItem, Stage } from "@/types"

export const beatWords = (data: Bundle, beat: Beat) =>
  data.cut.words
    .filter((w) => w.i >= beat.firstWord && w.i <= beat.lastWord)
    .map((w) => w.text)
    .join(" ")
export const beatAt = (data: Bundle, t: number) => data.beats.find((b) => t >= b.start && t < b.end) ?? (t >= (data.beats.at(-1)?.end ?? Infinity) ? data.beats.at(-1) : undefined)
export const openNotes = (data: Bundle, tab: Stage, beatId: string) => data.notes.filter((n) => n.tab === tab && n.status === "open" && n.beat === beatId).length

interface MiddleProps {
  data: Bundle
  seek(t: number): void
  video: HTMLVideoElement
  currentBeat: string | null
}

function useReview(data: Bundle, tab: "edit" | "sound") {
  const { slug } = useShell()
  const video = useVideoElement(mediaUrl(slug, "preview.mp4", data.preview.at))
  const total = data.cut.duration
  const dataRef = useRef(data)
  dataRef.current = data
  const notesRef = useRef<NotesHandle>(null)
  const [currentBeat, setCurrentBeat] = useState<string | null>(null)

  const seek = useCallback((t: number) => (video.currentTime = Math.min(Math.max(0, t), Math.max(0, total - 0.02))), [video, total])
  const pauseSeek = useCallback(
    (t: number) => {
      video.pause()
      seek(t)
    },
    [video, seek],
  )
  const jump = useCallback(
    (dir: number) => {
      const t = video.currentTime
      const starts = dataRef.current.beats.map((b) => b.start)
      const next = dir > 0 ? starts.find((s) => s > t + 0.05) : [...starts].reverse().find((s) => s < t - 0.3)
      if (next !== undefined) seek(next)
    },
    [video, seek],
  )

  // A beat was re-rendered: load the new preview and stay on the same moment.
  const lastAt = useRef(data.preview.at)
  useEffect(() => {
    if (data.preview.at === lastAt.current) return
    lastAt.current = data.preview.at
    const t = video.currentTime
    const wasPlaying = !video.paused
    video.addEventListener(
      "loadedmetadata",
      () => {
        seek(t)
        if (wasPlaying) video.play().catch(() => {})
      },
      { once: true },
    )
    video.src = mediaUrl(slug, "preview.mp4", data.preview.at)
    toast("New render loaded")
  }, [data.preview.at, slug, video, seek])

  useFrameLoop(
    useCallback(() => {
      const id = beatAt(dataRef.current, video.currentTime)?.id ?? null
      setCurrentBeat((prev) => (prev === id ? prev : id))
    }, [video]),
  )

  const handle = useMemo(
    () => ({
      keys(e: KeyboardEvent) {
        if (e.metaKey || e.ctrlKey) return false
        if (e.key === " ") {
          if (video.paused) video.play().catch(() => {})
          else video.pause()
          return true
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          video.pause()
          seek(video.currentTime + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 1 / 30))
          return true
        }
        if (e.key === "[") return jump(-1), true
        if (e.key === "]") return jump(1), true
        if (e.key.toLowerCase() === "n") {
          video.pause()
          notesRef.current?.focus()
          return true
        }
        return false
      },
    }),
    [video, seek, jump],
  )
  useViewHandle(handle)

  useEffect(() => {
    bridge.seek = pauseSeek
    return () => {
      bridge.seek = undefined
    }
  }, [pauseSeek])

  const player = (
    <Player
      video={video}
      width={data.video.width}
      height={data.video.height}
      timeLabel={(t) => `${fmtTime(t)} / ${fmtTime(total)}`}
      extras={
        <div className="flex">
          <IconButton label="Previous beat" shortcut="[" onClick={() => jump(-1)} data-testid="beat-prev">
            <ChevronLeft />
          </IconButton>
          <IconButton label="Next beat" shortcut="]" onClick={() => jump(1)} data-testid="beat-next">
            <ChevronRight />
          </IconButton>
        </div>
      }
      below={<StaleBanner data={data} />}
    />
  )

  const notes = (
    <Notes
      ref={notesRef}
      tab={tab}
      notes={data.notes}
      beats={data.beats}
      getTime={() => video.currentTime}
      getBeat={() => beatAt(dataRef.current, video.currentTime)?.id ?? null}
      formatTime={(t) => fmtTime(t)}
      onSeek={pauseSeek}
    />
  )

  const timeline = <BeatTimeline data={data} tab={tab} video={video} seek={pauseSeek} currentBeat={currentBeat} />
  return { video, player, notes, timeline, seek: pauseSeek, currentBeat }
}

function StaleBanner({ data }: { data: Bundle }) {
  if (data.preview.current) return null
  const behind = data.beats.filter((b) => !b.rendered).map((b) => b.id)
  return (
    <p role="status" className="flex items-center gap-2 rounded-md border border-warn/30 bg-warn/10 px-2.5 py-1.5 text-[12.5px] text-warn" data-testid="stale-banner">
      <TriangleAlert className="size-3.5 shrink-0" />
      {behind.length ? `This preview is behind. Waiting on a render for ${behind.join(", ")}.` : "This preview is behind the latest changes."}
    </p>
  )
}

// ------------------------------------------------------------ the beat timeline

function BeatTimeline({ data, tab, video, seek, currentBeat }: { data: Bundle; tab: Stage; video: HTMLVideoElement; seek(t: number): void; currentBeat: string | null }) {
  const total = data.cut.duration
  const head = useRef<HTMLDivElement>(null)
  const scrub = useRef<HTMLDivElement>(null)
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / total) * 100))}%`

  useFrameLoop(
    useCallback(() => {
      const t = video.currentTime
      if (head.current) head.current.style.left = pct(t)
      scrub.current?.setAttribute("aria-valuenow", t.toFixed(2))
      scrub.current?.setAttribute("aria-valuetext", fmtTime(t))
    }, [video, total]),
  )

  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => (total / s) <= 14) ?? 120
  const ticks: number[] = []
  for (let t = 0; t <= total; t += step) ticks.push(t)

  const seekAtPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    seek(((e.clientX - r.left) / r.width) * total)
  }

  const pins = data.notes.filter((n) => n.tab === tab && n.t !== null && n.t !== undefined)
  const hits = tab === "sound" ? data.sound : []
  const trackLabel = "tabular flex items-center border-t border-border px-2 text-[10.5px] text-subtle"

  return (
    <section aria-labelledby="timeline-title" className="flex min-h-full flex-col" data-testid="timeline">
      <h2 id="timeline-title" className="sr-only">
        Timeline
      </h2>
      <div className="flex min-h-[150px] flex-1">
        <div className="flex w-20 shrink-0 flex-col border-r border-border bg-panel" aria-hidden="true">
          <div className="tabular flex h-6 items-center px-2 text-[10.5px] text-subtle">TC</div>
          <div className={cn(trackLabel, "h-14")}>Beats</div>
          <div className={cn(trackLabel, "flex-1")}>{tab === "sound" ? "Notes · SFX" : "Notes"}</div>
        </div>
        <div className="relative min-w-0 flex-1 bg-[var(--tl-bed)]">
          {/* Ruler, also the playhead scrubber. */}
          <div
            ref={scrub}
            role="slider"
            tabIndex={0}
            aria-label="Playhead"
            aria-valuemin={0}
            aria-valuemax={round3(total)}
            aria-valuenow={0}
            data-testid="scrubber"
            className="relative h-6 cursor-pointer border-b border-[var(--tl-tick)] bg-[var(--tl-ruler)] focus-visible:outline-2"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              seekAtPointer(e)
            }}
            onPointerMove={(e) => e.buttons & 1 && seekAtPointer(e)}
            onKeyDown={(e) => {
              const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
              if (d) {
                e.preventDefault()
                seek(video.currentTime + d * (e.shiftKey ? 1 : 1 / 30))
              } else if (e.key === "Home") seek(0)
              else if (e.key === "End") seek(total)
            }}
          >
            {ticks.map((t) => (
              <span key={t} className="tabular absolute bottom-0 h-2.5 border-l border-[var(--tl-tick)] pl-1 text-[10px] leading-none text-[var(--tl-text)]" style={{ left: pct(t) }} aria-hidden="true">
                <span className="absolute bottom-3 left-1">{fmtTime(t, 0)}</span>
              </span>
            ))}
          </div>
          {/* Beats track. */}
          <ol className="relative h-14 border-b border-border" aria-label="Beats">
            {data.beats.map((b) => {
              const open = openNotes(data, tab, b.id)
              const now = b.id === currentBeat
              return (
                <li key={b.id} className="absolute inset-y-1" style={{ left: pct(b.start), width: `calc(${pct(b.duration)} - 2px)` }}>
                  <button
                    type="button"
                    onClick={() => seek(b.start)}
                    aria-current={now ? "true" : undefined}
                    aria-label={`${b.id} ${b.title || "Untitled beat"}, ${fmtTime(b.start)} to ${fmtTime(b.end)}${b.rendered ? "" : ", waiting on a render"}${open ? `, ${plural(open, "open note")}` : ""}`}
                    data-testid={`strip-beat-${b.id}`}
                    data-start={b.start}
                    data-end={b.end}
                    data-rendered={b.rendered}
                    className={cn(
                      "flex size-full flex-col items-start justify-center overflow-hidden rounded-[4px] border px-2 text-left transition-colors",
                      b.rendered ? "border-[var(--tl-piece-edge)] bg-[var(--tl-piece)] hover:brightness-125" : "hatch border-dashed border-warn/50 bg-warn/5",
                      now && "border-blue ring-1 ring-blue",
                    )}
                  >
                    <span className="tabular flex w-full items-center gap-1 text-[10.5px] text-muted-foreground">
                      {b.id}
                      {open ? <span className="ml-auto size-1.5 shrink-0 rounded-full bg-note" /> : null}
                    </span>
                    <span className="w-full truncate text-[12px] text-foreground">{b.title}</span>
                  </button>
                </li>
              )
            })}
          </ol>
          {/* Markers track: note pins and sound effects. */}
          <ul className="relative h-[calc(100%-5rem)] min-h-14" aria-label={tab === "sound" ? "Notes and sound effects" : "Notes"}>
            {hits.map((s, k) => (
              <li key={`sfx-${k}`} className="absolute top-1" style={{ left: pct(s.start) }}>
                <button
                  type="button"
                  onClick={() => seek(Math.max(0, s.start - 0.4))}
                  className="flex h-6 max-w-36 items-center gap-1 truncate rounded-[4px] border border-blue/40 bg-blue/15 px-1.5 text-[11px] text-foreground hover:bg-blue/25"
                  aria-label={`Sound effect ${fileLabel(s.src)} at ${fmtTime(s.start)}`}
                  data-testid={`sfx-marker-${k}`}
                  data-start={s.start}
                  data-sound={fileLabel(s.src)}
                >
                  <Volume2 className="size-3 shrink-0" /> {fileLabel(s.src)}
                </button>
              </li>
            ))}
            {pins.map((n) => (
              <li key={n.id} className={cn("absolute -translate-x-1/2", hits.length ? "top-8" : "top-1")} style={{ left: pct(n.t!) }}>
                <button
                  type="button"
                  onClick={() => seek(n.t!)}
                  className={cn("flex size-6 items-center justify-center rounded-[4px] border", n.status === "open" ? "border-note/50 bg-note/15 text-note" : "border-faint bg-panel text-subtle")}
                  aria-label={`Note at ${fmtTime(n.t)}: ${n.text}`}
                  title={n.text}
                  data-testid={`pin-${n.id}`}
                  data-status={n.status}
                  data-t={n.t}
                >
                  <StickyNote className="size-3" />
                </button>
              </li>
            ))}
          </ul>
          <div ref={head} className="pointer-events-none absolute inset-y-0 w-px bg-blue" aria-hidden="true">
            <div className="absolute -left-[5px] top-0 h-2.5 w-[11px] bg-blue [clip-path:polygon(0_0,100%_0,100%_50%,50%_100%,0_50%)]" />
          </div>
        </div>
      </div>
    </section>
  )
}

// ------------------------------------------------------------ Edit

export function EditTab({ data }: { data: Bundle }) {
  const r = useReview(data, "edit")
  const rows = useRef(new Map<string, HTMLButtonElement>())
  useEffect(() => {
    if (r.currentBeat && !r.video.paused) rows.current.get(r.currentBeat)?.scrollIntoView({ block: "nearest" })
  }, [r.currentBeat, r.video])

  const center = (
    <section aria-labelledby="beats-title" className="flex h-full min-h-0 flex-col">
      <PanelHead id="beats-title" title="Beats">
        <span className="text-[12px] text-subtle">Click a beat to jump to it.</span>
      </PanelHead>
      <ScrollArea className="min-h-0 flex-1">
        <ol className="flex flex-col gap-px p-2">
          {data.beats.map((b) => {
            const open = openNotes(data, "edit", b.id)
            const now = b.id === r.currentBeat
            return (
              <li key={b.id}>
                <button
                  type="button"
                  ref={(el) => {
                    if (el) rows.current.set(b.id, el)
                  }}
                  onClick={() => r.seek(b.start)}
                  aria-current={now ? "true" : undefined}
                  data-testid={`beat-${b.id}`}
                  data-start={b.start}
                  data-end={b.end}
                  data-rendered={b.rendered}
                  className={cn("flex w-full flex-col gap-1 rounded-md border border-transparent p-2.5 text-left hover:bg-accent", now && "border-blue/50 bg-blue/10")}
                >
                  <span className="flex w-full items-center gap-2">
                    <span className="tabular text-[11px] text-muted-foreground">{b.id}</span>
                    <span className="truncate font-medium">{b.title || "Untitled beat"}</span>
                    <span className="tabular ml-auto text-[11px] text-muted-foreground">{fmtTime(b.start)}</span>
                  </span>
                  <span className="line-clamp-2 text-[12.5px] text-muted-foreground">{beatWords(data, b)}</span>
                  {!b.rendered || open ? (
                    <span className="flex gap-1.5">
                      {!b.rendered ? (
                        <Badge variant="outline" className="border-warn/40 text-warn">
                          Waiting on a render
                        </Badge>
                      ) : null}
                      {open ? (
                        <Badge variant="outline" className="border-note/40 text-note">
                          {plural(open, "open note")}
                        </Badge>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ol>
      </ScrollArea>
    </section>
  )
  return <EditorLayout id="edit" viewer={r.player} center={center} inspector={r.notes} timeline={r.timeline} />
}

// ------------------------------------------------------------ Sound

export function SoundTab({ data }: { data: Bundle }) {
  const r = useReview(data, "sound")
  const center = <SoundPanel data={data} seek={r.seek} video={r.video} currentBeat={r.currentBeat} />
  return <EditorLayout id="sound" viewer={r.player} center={center} inspector={r.notes} timeline={r.timeline} />
}

function SoundPanel({ data, seek, video }: MiddleProps) {
  const [sounds, setSounds] = useState<SfxItem[] | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [audio] = useState(() => new Audio())

  const load = useCallback(async () => {
    try {
      setSounds(await api<SfxItem[]>("GET", "/api/sfx"))
    } catch (e) {
      toastError(e)
      setSounds([])
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    const end = () => setPlaying(null)
    audio.addEventListener("ended", end)
    return () => {
      audio.removeEventListener("ended", end)
      audio.pause()
    }
  }, [audio])

  const toggle = (file: string) => {
    if (playing === file) {
      audio.pause()
      return setPlaying(null)
    }
    video.pause()
    audio.src = `/sfx/${encodeURIComponent(file)}`
    audio.play().catch(() => {})
    setPlaying(file)
  }

  const choose = async (s: SfxItem, keep: boolean) => {
    try {
      await api("PUT", `/api/sfx/${encodeURIComponent(s.file)}`, { keep: s.keep === keep ? null : keep })
      await load()
    } catch (e) {
      toastError(e)
    }
  }

  const order = (k: boolean | null) => (k === true ? 0 : k === null ? 1 : 2)
  const sorted = [...(sounds ?? [])].sort((a, b) => order(a.keep) - order(b.keep) || a.file.localeCompare(b.file))

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <section aria-labelledby="placed-title">
          <PanelHead id="placed-title" title="Effects in this video">
            <span className="tabular text-[11px] text-subtle">{data.sound.length}</span>
          </PanelHead>
          <ul className="flex flex-col gap-px p-2">
            {data.sound.length ? (
              data.sound.map((s, k) => (
                <li key={k}>
                  <button
                    type="button"
                    onClick={() => seek(Math.max(0, s.start - 0.4))}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent"
                    data-testid={`sfx-placed-${k}`}
                    data-start={s.start}
                    data-sound={fileLabel(s.src)}
                    aria-label={`${fileLabel(s.src)} at ${fmtTime(s.start)}, jump there`}
                  >
                    <span className="tabular w-12 text-[11.5px] text-blue">{fmtTime(s.start)}</span>
                    <span className="font-medium">{fileLabel(s.src)}</span>
                    <span className="tabular text-[11px] text-muted-foreground">{beatAt(data, s.start)?.id ?? ""}</span>
                    {s.volume !== null && s.volume !== undefined ? <span className="tabular ml-auto text-[11px] text-subtle">vol {Number(s.volume).toFixed(2)}</span> : null}
                  </button>
                </li>
              ))
            ) : (
              <li className="p-2 text-muted-foreground">No effects placed yet.</li>
            )}
          </ul>
        </section>
        <section aria-labelledby="sfx-title" className="border-t border-border">
          <PanelHead id="sfx-title" title="Sound library">
            <span className="text-[12px] text-subtle">Claude only uses the sounds you keep.</span>
          </PanelHead>
          <ul className="flex flex-col gap-px p-2">
            {sounds === null ? (
              <li className="p-2 text-muted-foreground">Loading…</li>
            ) : !sorted.length ? (
              <li className="p-2 text-muted-foreground">The sound library is empty. Ask Claude to add one.</li>
            ) : (
              sorted.map((s) => {
                const name = fileLabel(s.file)
                const on = playing === s.file
                return (
                  <li key={s.file} className={cn("flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-panel", s.keep === false && "opacity-55")} data-testid={`sfx-${name}`} data-keep={String(s.keep)}>
                    <Button size="icon-sm" variant="secondary" onClick={() => toggle(s.file)} aria-label={`${on ? "Stop" : "Play"} ${name}`} aria-pressed={on} data-testid={`sfx-play-${name}`}>
                      {on ? <Pause /> : <Play />}
                    </Button>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{name}</span>
                      {s.description ? <span className="line-clamp-1 text-[12px] text-muted-foreground" title={s.description}>{s.description}</span> : null}
                    </div>
                    {s.duration ? <span className="tabular text-[11px] text-subtle">{Number(s.duration).toFixed(1)}s</span> : null}
                    <div className="flex shrink-0 gap-1" role="group" aria-label={`Keep or reject ${name}`}>
                      <Button size="xs" variant={s.keep === true ? "default" : "outline"} aria-pressed={s.keep === true} onClick={() => choose(s, true)} data-testid={`sfx-keep-${name}`}>
                        Keep
                      </Button>
                      <Button size="xs" variant="outline" className={cn(s.keep === false && "border-note/50 text-note")} aria-pressed={s.keep === false} onClick={() => choose(s, false)} data-testid={`sfx-reject-${name}`}>
                        Reject
                      </Button>
                    </div>
                  </li>
                )
              })
            )}
          </ul>
        </section>
      </ScrollArea>
    </div>
  )
}

