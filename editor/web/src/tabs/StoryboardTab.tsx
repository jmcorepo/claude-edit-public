import { useEffect, useMemo, useRef, useState } from "react"
import { MessageSquarePlus } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Empty } from "@/components/bits"
import { Notes, type NotesHandle } from "@/components/Notes"
import { fmtTime, mediaUrl, plural } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useMediaQuery, useShell, useViewHandle } from "@/shell"
import type { Bundle } from "@/types"
import { beatWords, openNotes } from "./ReviewTab"

export function StoryboardTab({ data }: { data: Bundle }) {
  const { slug } = useShell()
  const [target, setTarget] = useState<string | null>(null)
  const [still, setStill] = useState<{ src: string; label: string } | null>(null)
  const notesRef = useRef<NotesHandle>(null)
  const narrow = useMediaQuery("(max-width: 960px)")
  const targetRef = useRef(target)
  targetRef.current = target

  useEffect(() => {
    if (target && !data.beats.some((b) => b.id === target)) setTarget(null)
  }, [data.beats, target])

  const select = (id: string) => {
    const next = targetRef.current === id ? null : id
    setTarget(next)
    if (next) setTimeout(() => notesRef.current?.focus(), 0)
  }

  const handle = useMemo(
    () => ({
      keys(e: KeyboardEvent) {
        if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === "n") {
          notesRef.current?.focus()
          return true
        }
        return false
      },
    }),
    [],
  )
  useViewHandle(handle)

  const ar = `${data.video.width} / ${data.video.height}`
  const board = !data.beats.length ? (
    <Empty title="No storyboard yet">Claude plans the graphics beat by beat while you trim the cut. Each beat shows up here as stills before anything is rendered.</Empty>
  ) : (
    <section aria-label="Storyboard" className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3 p-3">
      {data.beats.map((b) => {
        const open = openNotes(data, "storyboard", b.id)
        const on = target === b.id
        return (
          <Card key={b.id} className={cn("gap-0 overflow-hidden rounded-lg border border-border bg-panel py-0 shadow-none ring-0", on && "border-blue ring-1 ring-blue")} data-testid={`beat-${b.id}`} data-start={b.start} data-end={b.end} data-captions={b.captions}>
            <div className="flex gap-1 bg-black p-2">
              {b.stills.length ? (
                b.stills.map((s, i) => {
                  const src = mediaUrl(slug, s, b.stillsMadeAt ? Date.parse(b.stillsMadeAt) : "")
                  const label = `Still ${i + 1} of beat ${b.id}`
                  return (
                    <button key={s} type="button" className="min-w-0 flex-1 overflow-hidden rounded-[4px] outline-offset-2" onClick={() => setStill({ src, label })} aria-label={`Enlarge ${label.toLowerCase()}`} data-testid={`still-${b.id}-${i + 1}`}>
                      <img src={src} alt="" loading="lazy" className="w-full object-cover" style={{ aspectRatio: ar }} />
                    </button>
                  )
                })
              ) : (
                <div className="flex flex-1 items-center justify-center rounded-[4px] border border-dashed border-faint text-[12px] text-subtle" style={{ aspectRatio: ar, maxHeight: 220 }}>
                  No still yet
                </div>
              )}
            </div>
            <div className="flex flex-1 flex-col gap-2 p-3">
              <header className="flex items-baseline gap-2">
                <span className="tabular text-[11px] text-muted-foreground">{b.id}</span>
                <h3 className="truncate text-[14px] font-semibold">{b.title || "Untitled beat"}</h3>
                <span className="tabular ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {fmtTime(b.start)}–{fmtTime(b.end)}
                </span>
              </header>
              <p className={cn("text-[13px]", !b.visual && "text-subtle italic")}>{b.visual || "Nothing over the footage."}</p>
              <p className="text-[12.5px] text-muted-foreground">“{beatWords(data, b)}”</p>
              <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                {b.captions === "off" ? <Badge variant="outline">Captions off</Badge> : null}
                {open ? (
                  <Badge variant="outline" className="border-note/40 text-note">
                    {plural(open, "open note")}
                  </Badge>
                ) : null}
                <Button size="sm" variant={on ? "default" : "outline"} className="ml-auto" onClick={() => select(b.id)} aria-pressed={on} data-testid={`beat-note-${b.id}`}>
                  <MessageSquarePlus /> {on ? "Writing a note about this" : "Note about this beat"}
                </Button>
              </div>
            </div>
          </Card>
        )
      })}
    </section>
  )

  const notes = (
    <Notes
      ref={notesRef}
      tab="storyboard"
      timeless
      notes={data.notes}
      beats={data.beats}
      getTime={() => null}
      getBeat={() => targetRef.current}
      formatTime={() => ""}
      where={() => (targetRef.current ? `About ${targetRef.current}` : "About the whole storyboard")}
      onPick={select}
    />
  )

  const dialog = (
    <Dialog open={Boolean(still)} onOpenChange={(o) => !o && setStill(null)}>
      <DialogContent className="max-h-[92vh] w-auto max-w-[92vw] border-faint bg-black p-2 sm:max-w-[92vw]" data-testid="still-dialog">
        <DialogTitle className="sr-only">{still?.label}</DialogTitle>
        <DialogDescription className="sr-only">The still at full size.</DialogDescription>
        {still ? <img src={still.src} alt={still.label} className="max-h-[86vh] w-auto rounded-sm" /> : null}
      </DialogContent>
    </Dialog>
  )

  if (narrow)
    return (
      <div className="flex flex-col gap-px bg-border">
        <div className="bg-background">{board}</div>
        <div className="h-[520px] bg-panel">{notes}</div>
        {dialog}
      </div>
    )

  return (
    <>
      <ResizablePanelGroup orientation="horizontal" id="storyboard-columns" className="h-full min-h-0">
        <ResizablePanel id="storyboard-board" minSize={320}>
          <ScrollArea className="h-full">{board}</ScrollArea>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="storyboard-notes" defaultSize={340} minSize={260}>
          <div className="h-full bg-panel">{notes}</div>
        </ResizablePanel>
      </ResizablePanelGroup>
      {dialog}
    </>
  )
}

