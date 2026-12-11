import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Textarea } from "@/components/ui/textarea"
import { PanelHead } from "@/components/bits"
import { bridge } from "@/agent"
import { api, toastError } from "@/lib/api"
import { useShell } from "@/shell"
import type { Beat, Note, Stage } from "@/types"
import { cn } from "@/lib/utils"

export interface NotesHandle {
  focus(): void
}

interface Props {
  tab: Stage
  notes: Note[]
  beats: Beat[]
  getTime: () => number | null
  getBeat?: () => string | null
  formatTime: (t: number) => string
  onSeek?: (t: number) => void
  onPick?: (beat: string) => void
  /** Replaces the "at 0:12.3 in b03" label. */
  where?: () => string
  timeless?: boolean
}

/** The notes column. Notes wait here until Claude is told in chat to work through them. */
export const Notes = forwardRef<NotesHandle, Props>(function Notes({ tab, notes, beats, getTime, getBeat, formatTime, onSeek, onPick, where, timeless = false }, ref) {
  const { slug, reload } = useShell()
  const input = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState("")

  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), [])

  const props = useRef({ getTime, getBeat, formatTime, where })
  props.current = { getTime, getBeat, formatTime, where }
  useEffect(() => {
    const refresh = () => {
      const p = props.current
      let next: string
      if (p.where) next = p.where()
      else {
        const t = p.getTime()
        const beat = p.getBeat?.()
        next = `at ${t === null ? "–" : p.formatTime(t)}${beat ? ` in ${beat}` : ""}`
      }
      setAt((prev) => (prev === next ? prev : next))
    }
    refresh()
    const id = setInterval(refresh, 120)
    return () => clearInterval(id)
  }, [])

  const add = useCallback(
    async (body: string, extra: { t?: number | null; beat?: string | null } = {}) => {
      const p = props.current
      const t = extra.t !== undefined ? extra.t : timeless ? null : p.getTime()
      const beat = extra.beat !== undefined ? extra.beat : (p.getBeat?.() ?? null)
      await api("POST", `/api/videos/${slug}/notes`, { tab, text: body, t, beat })
      await reload()
    },
    [slug, tab, timeless, reload],
  )

  useEffect(() => {
    bridge.addNote = (body, opts) => add(body, opts)
    return () => {
      if (bridge.addNote) bridge.addNote = undefined
    }
  }, [add])

  async function submit() {
    const body = text.trim()
    if (!body) return input.current?.focus()
    setBusy(true)
    try {
      await add(body)
      setText("")
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn()
      await reload()
    } catch (e) {
      toastError(e)
    }
  }

  const mine = notes
    .filter((n) => n.tab === tab)
    .sort((a, b) => (a.status === b.status ? (a.t ?? 0) - (b.t ?? 0) : a.status === "open" ? -1 : 1))
  const open = mine.filter((n) => n.status === "open").length

  return (
    <aside aria-labelledby={`notes-title-${tab}`} className="flex h-full min-h-0 flex-col" data-testid="notes">
      <PanelHead id={`notes-title-${tab}`} title="Notes">
        {open ? (
          <Badge variant="outline" className="border-note/40 text-note" data-testid="notes-open-count">
            {open} open
          </Badge>
        ) : null}
      </PanelHead>
      <form
        className="flex shrink-0 flex-col gap-2 border-b border-border p-3"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Textarea
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder="What should change here?"
          aria-label="New note"
          data-testid="note-input"
          className="min-h-16 resize-none text-[13px]"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="flex items-center gap-2">
          <span className="tabular truncate text-[12px] text-muted-foreground" data-testid="note-at">
            {at}
          </span>
          <Button type="submit" size="sm" className="ml-auto" disabled={busy} data-testid="note-add">
            Add note <span className="tabular text-[11px] opacity-50">⌘↵</span>
          </Button>
        </div>
      </form>
      <ScrollArea className="min-h-0 flex-1">
        <ul className="flex flex-col gap-px p-2" aria-label="Notes on this tab" data-testid="notes-list">
          {mine.length ? (
            mine.map((n) => (
              <NoteItem
                key={n.id}
                note={n}
                knownBeat={Boolean(n.beat && beats.some((b) => b.id === n.beat))}
                formatTime={formatTime}
                onSeek={onSeek}
                onPick={onPick}
                onReopen={() => act(() => api("PATCH", `/api/videos/${slug}/notes/${n.id}`, { status: "open" }))}
                onDelete={() => act(() => api("DELETE", `/api/videos/${slug}/notes/${n.id}`))}
              />
            ))
          ) : (
            <li className="p-2 text-muted-foreground">{timeless ? "No notes yet." : "No notes yet. Pause on the moment you mean and write what should change."}</li>
          )}
        </ul>
        <p className="px-4 pb-3 text-[12px] text-subtle">Notes wait here until you tell Claude to work through them.</p>
      </ScrollArea>
    </aside>
  )
})

function NoteItem({
  note: n,
  knownBeat,
  formatTime,
  onSeek,
  onPick,
  onReopen,
  onDelete,
}: {
  note: Note
  knownBeat: boolean
  formatTime: (t: number) => string
  onSeek?: (t: number) => void
  onPick?: (beat: string) => void
  onReopen: () => void
  onDelete: () => void
}) {
  const done = n.status === "done"
  return (
    <li
      className={cn("group flex flex-col gap-1.5 rounded-md border border-transparent p-2 hover:border-border hover:bg-panel", done && "opacity-70")}
      data-testid={`note-${n.id}`}
      data-status={n.status}
      data-t={n.t ?? ""}
      data-beat={n.beat ?? ""}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {n.t !== null && n.t !== undefined ? (
          <Button size="xs" variant="outline" className="tabular" onClick={() => onSeek?.(n.t!)} aria-label={`Jump to ${formatTime(n.t)}`} data-testid={`note-jump-${n.id}`}>
            {formatTime(n.t)}
          </Button>
        ) : null}
        {knownBeat && n.beat ? (
          onPick ? (
            <Button size="xs" variant="ghost" className="tabular text-muted-foreground" onClick={() => onPick(n.beat!)} aria-label={`Write another note about ${n.beat}`}>
              {n.beat}
            </Button>
          ) : (
            <span className="tabular text-[11px] text-muted-foreground">{n.beat}</span>
          )
        ) : null}
        {done ? (
          <Badge variant="outline" className="border-ok/40 text-ok">
            Done
          </Badge>
        ) : (
          <span className="size-1.5 rounded-full bg-note" aria-label="Open" />
        )}
      </div>
      <p className="text-[13px] whitespace-pre-wrap">{n.text}</p>
      {n.reply ? (
        <p className="border-l-2 border-blue/60 pl-2 text-[12.5px] text-muted-foreground" data-testid={`note-reply-${n.id}`}>
          <span className="sr-only">Claude replied: </span>
          {n.reply}
        </p>
      ) : null}
      <div className="flex gap-1">
        {done ? (
          <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onReopen} data-testid={`note-reopen-${n.id}`}>
            Reopen
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={onDelete} aria-label="Delete note" data-testid={`note-delete-${n.id}`}>
          Delete
        </Button>
      </div>
    </li>
  )
}
