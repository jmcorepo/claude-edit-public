import { useCallback, useEffect, useRef, type ReactNode } from "react"
import { Pause, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Kbd } from "@/components/bits"
import { fmtTime } from "@/lib/api"
import { useFrameLoop, usePaused } from "@/shell"
import type { Framing } from "@/types"

interface Props {
  video: HTMLVideoElement
  width: number
  height: number
  /** The raw footage's shape, when the frame crops it. */
  source?: { width: number; height: number } | null
  framing?: Framing | null
  timeLabel?: (t: number) => string
  extras?: ReactNode
  below?: ReactNode
}

/** A video in a frame of the output shape, with the framing crop applied, and a transport bar. */
export function Player({ video, width, height, source = null, framing = null, timeLabel, extras, below }: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  const paused = usePaused(video)
  const framingRef = useRef(framing)
  framingRef.current = framing

  const toggle = useCallback(() => {
    if (video.paused) video.play().catch(() => {})
    else video.pause()
  }, [video])

  const applyFraming = useCallback(() => {
    const frame = frameRef.current
    const f = framingRef.current
    if (!frame) return
    if (!source || !f) {
      Object.assign(video.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "contain", left: "0", top: "0", maxWidth: "none", maxHeight: "none" })
      return
    }
    const box = frame.getBoundingClientRect()
    if (!box.width) return
    const scale = Math.max(box.width / source.width, box.height / source.height) * (f.zoom || 1)
    const w = source.width * scale
    const h = source.height * scale
    // The cropped video is larger than the frame on purpose; the base stylesheet's `video { max-width: 100% }` would squash it.
    Object.assign(video.style, { position: "absolute", inset: "auto", width: `${w}px`, height: `${h}px`, left: `${-(w - box.width) * f.x}px`, top: `${-(h - box.height) * f.y}px`, objectFit: "fill", maxWidth: "none", maxHeight: "none" })
  }, [video, source])

  // Put the tab's video element in the frame.
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    frame.prepend(video)
    applyFraming()
    const ro = new ResizeObserver(applyFraming)
    ro.observe(frame)
    return () => {
      ro.disconnect()
      if (video.parentNode === frame) frame.removeChild(video)
    }
  }, [video, applyFraming])

  useEffect(applyFraming, [framing, applyFraming])

  const labelRef = useRef(timeLabel)
  labelRef.current = timeLabel
  const last = useRef("")
  useFrameLoop(
    useCallback(() => {
      const t = video.currentTime
      const text = labelRef.current ? labelRef.current(t) : fmtTime(t)
      if (text !== last.current && timeRef.current) {
        timeRef.current.textContent = text
        last.current = text
      }
      rootRef.current?.setAttribute("data-current-time", t.toFixed(3))
    }, [video]),
  )

  return (
    <section ref={rootRef} aria-label="Viewer" data-testid="player" className="flex h-full min-h-0 flex-col gap-2">
      {/* A size container, so the frame can take the largest box of its shape that fits, tall or wide. */}
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-md bg-black [container-type:size]">
        <div
          ref={frameRef}
          className="relative overflow-hidden rounded-sm bg-[#050505] outline outline-1 outline-faint"
          style={{ aspectRatio: `${width} / ${height}`, width: `min(100cqw, calc(100cqh * ${width} / ${height}))` }}
          onClick={toggle}
          aria-hidden="true"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Transport">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon" variant="secondary" onClick={toggle} aria-label={paused ? "Play" : "Pause"} aria-pressed={!paused} data-testid="play">
              {paused ? <Play /> : <Pause />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {paused ? "Play" : "Pause"} <Kbd>Space</Kbd>
          </TooltipContent>
        </Tooltip>
        <span ref={timeRef} className="tabular text-[12px] text-foreground" aria-live="off" data-testid="timecode">
          0:00.0
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {extras}
          <Select defaultValue="1" onValueChange={(v) => (video.playbackRate = Number(v))}>
            <SelectTrigger size="sm" className="w-[76px] tabular" aria-label="Playback speed" data-testid="speed">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["1", "1.25", "1.5", "2"].map((r) => (
                <SelectItem key={r} value={r} className="tabular">
                  {r}×
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {below}
    </section>
  )
}
