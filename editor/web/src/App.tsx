import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Check, Clapperboard } from "lucide-react"
import { toast } from "sonner"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Count, Empty, StatusDot } from "@/components/bits"
import { bridge, registerAgentTools } from "@/agent"
import { api, plural, toastError } from "@/lib/api"
import { ShellContext, type ShellApi, type ViewHandle } from "@/shell"
import { CutTab } from "@/tabs/CutTab"
import { StoryboardTab } from "@/tabs/StoryboardTab"
import { EditTab, SoundTab } from "@/tabs/ReviewTab"
import { LibraryTab } from "@/tabs/LibraryTab"
import type { Bundle, Stage, TabId, VideoSummary } from "@/types"

const STAGES: Stage[] = ["cut", "storyboard", "edit", "sound"]
const TABS: { id: TabId; label: string }[] = [
  { id: "cut", label: "Cut" },
  { id: "storyboard", label: "Storyboard" },
  { id: "edit", label: "Edit" },
  { id: "sound", label: "Sound" },
  { id: "library", label: "Library" },
]
const isStage = (t: TabId): t is Stage => (STAGES as string[]).includes(t)
const isTab = (t: string): t is TabId => TABS.some((x) => x.id === t)

const GUIDE: Record<TabId, (d: Bundle) => string> = {
  cut(d) {
    if (!d.cuts) return "No rough cut yet. Ask Claude for one."
    if (d.approvals.cut === "approved") return "Rough cut approved. Tell Claude to carry on."
    if (d.approvals.cut === "changed") return "The cut changed after you approved it. Check it and approve again."
    return "Listen through, fix any cut that lands too early or too late, then approve."
  },
  storyboard(d) {
    if (!d.beats.length) return "No storyboard yet. Claude plans it while you trim the cut."
    if (d.approvals.storyboard === "approved") return "Storyboard approved. Tell Claude to build it."
    if (d.approvals.storyboard === "changed") return "The storyboard changed after you approved it. Look again and approve."
    return "Read each beat. Leave a note on anything you would change, then approve. This is the cheap place to change your mind."
  },
  edit(d) {
    if (!d.preview.exists) return "Nothing built yet. Approve the cut and the storyboard, then tell Claude to build."
    if (!d.preview.current) return "This preview is behind the latest changes. Ask Claude to render."
    if (d.approvals.edit === "approved") return "Edit approved. Tell Claude to move on to sound."
    if (d.approvals.edit === "changed") return "Beats were re-rendered after you approved. Watch them and approve again."
    return "Watch it through. Pause where something is off and leave a note, then tell Claude to apply your notes."
  },
  sound(d) {
    if (!d.preview.exists) return "Sound comes after the edit is built."
    if (!d.sound.length) return "No sound effects placed yet. Approve the edit, then ask Claude to add sound."
    if (d.approvals.sound === "approved") return "Sound approved. Tell Claude to render the final."
    return "Listen with the effects in. Note any that are wrong, too loud or missing, then approve."
  },
  library: () => "Looks and graphics saved from earlier videos. Name one in chat to reuse it.",
}

const APPROVED_TOAST: Record<Stage, string> = { cut: "Rough cut approved", storyboard: "Storyboard approved", edit: "Edit approved", sound: "Sound approved" }
const APPROVE_LABEL: Record<Stage, string> = { cut: "Approve rough cut", storyboard: "Approve storyboard", edit: "Approve edit", sound: "Approve sound" }
const STATUS_TEXT = { approved: "approved", changed: "changed since it was approved", pending: "not approved yet" }

function canApprove(tab: Stage, d: Bundle): boolean {
  if (tab === "cut") return Boolean(d.cuts)
  if (tab === "storyboard") return d.beats.length > 0
  if (tab === "edit") return d.preview.current
  return d.preview.current && d.sound.length > 0
}

function readHash(): [string, string] {
  const [slug = "", tab = ""] = decodeURIComponent(location.hash.slice(1)).split("/")
  return [slug, tab]
}

export default function App() {
  const [videos, setVideos] = useState<VideoSummary[]>([])
  const [slug, setSlug] = useState<string | null>(null)
  const [tab, setTab] = useState<TabId>("cut")
  const [data, setData] = useState<Bundle | null>(null)
  const [booted, setBooted] = useState(false)
  const [saveState, setSaveState] = useState("")
  const [confirm, setConfirm] = useState<{ open: number } | null>(null)
  const view = useRef<ViewHandle | null>(null)
  const busy = useRef(false)
  const dataRef = useRef(data)
  dataRef.current = data
  const slugRef = useRef(slug)
  slugRef.current = slug
  const tabRef = useRef(tab)
  tabRef.current = tab

  const reload = useCallback(async () => {
    const s = slugRef.current
    if (!s) return
    setData(await api<Bundle>("GET", `/api/videos/${s}`))
  }, [])

  const go = useCallback(async (nextSlug: string | null, nextTab: string) => {
    if (view.current?.flush) await view.current.flush().catch(toastError)
    const t: TabId = isTab(nextTab) ? nextTab : "cut"
    history.replaceState(null, "", nextSlug ? `#${nextSlug}/${t}` : "#")
    setSaveState("")
    if (nextSlug !== slugRef.current || !dataRef.current) {
      let fresh: Bundle | null = null
      if (nextSlug) {
        try {
          fresh = await api<Bundle>("GET", `/api/videos/${nextSlug}`)
        } catch (e) {
          toastError(e)
        }
      }
      setData(fresh)
      setSlug(nextSlug)
    }
    setTab(t)
  }, [])

  // Boot: read the hash, load the video list, then keep both fresh.
  useEffect(() => {
    registerAgentTools()
    let stop = false
    ;(async () => {
      let list: VideoSummary[] = []
      try {
        list = await api<VideoSummary[]>("GET", "/api/videos")
      } catch (e) {
        toastError(e)
      }
      if (stop) return
      setVideos(list)
      const [hashSlug, hashTab] = readHash()
      const first = list.some((v) => v.slug === hashSlug) ? hashSlug : (list[0]?.slug ?? null)
      await go(first, hashTab || "cut")
      setBooted(true)
    })()
    return () => {
      stop = true
    }
  }, [go])

  useEffect(() => {
    const poll = setInterval(async () => {
      const d = dataRef.current
      if (!slugRef.current || !d || busy.current || document.hidden) return
      try {
        const { version } = await api<{ version: string }>("GET", `/api/videos/${slugRef.current}/version`)
        if (version !== d.version && !view.current?.isDirty?.()) await reload()
      } catch {
        // The server is probably restarting; the next poll will find it.
      }
    }, 2000)
    // A new video may be created while the page is open.
    const list = setInterval(async () => {
      if (document.hidden) return
      try {
        const fresh = await api<VideoSummary[]>("GET", "/api/videos")
        setVideos((old) => (fresh.length !== old.length ? fresh : old))
        if (!slugRef.current && fresh[0]) go(fresh[0].slug, "cut")
      } catch {
        // Try again next time.
      }
    }, 6000)
    return () => {
      clearInterval(poll)
      clearInterval(list)
    }
  }, [reload, go])

  // Follow the hash when something else changes it (a link, an agent, the back button).
  useEffect(() => {
    const onHash = () => {
      const [hashSlug, hashTab] = readHash()
      if (hashSlug && (hashSlug !== slugRef.current || hashTab !== tabRef.current)) go(hashSlug, hashTab)
    }
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [go])

  // Shortcuts go to the mounted tab, never while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLElement && t.closest('input, textarea, select, [contenteditable], [role="combobox"], [role="slider"], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]')) return
      if (view.current?.keys?.(e)) e.preventDefault()
    }
    const onUnload = (e: BeforeUnloadEvent) => {
      if (view.current?.isDirty?.()) {
        view.current.flush?.()
        e.preventDefault()
      }
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("beforeunload", onUnload)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("beforeunload", onUnload)
    }
  }, [])

  const approve = useCallback(async (stage: Stage, approved: boolean) => {
    busy.current = true
    try {
      if (view.current?.flush) await view.current.flush()
      const fresh = await api<Bundle>("POST", `/api/videos/${slugRef.current}/approve`, { stage, approved })
      setData(fresh)
      toast.success(approved ? APPROVED_TOAST[stage] : "Approval taken back")
    } finally {
      busy.current = false
    }
  }, [])

  useEffect(() => {
    bridge.approve = approve
    bridge.state = () => {
      const d = dataRef.current
      return d && { slug: slugRef.current, tab, approvals: d.approvals, cuts: d.cuts, beats: d.beats.map(({ id, title, start, end, rendered }) => ({ id, title, start, end, rendered })), notes: d.notes, words: d.words.length, preview: d.preview }
    }
  }, [approve, tab])

  async function onApprove() {
    if (!data || !isStage(tab) || busy.current) return
    const approved = data.approvals[tab] === "approved"
    if (!approved) {
      const open = data.notes.filter((n) => n.tab === tab && n.status === "open").length
      if (open) return setConfirm({ open })
    }
    await approve(tab, !approved).catch(toastError)
  }

  const shell: ShellApi | null = useMemo(
    () =>
      slug
        ? {
            slug,
            reload,
            adopt: (d: Bundle) => setData(d),
            setSaveState,
            view,
          }
        : null,
    [slug, reload],
  )

  const stage = isStage(tab) ? tab : null
  const status = stage && data ? data.approvals[stage] : null
  const approvedNow = status === "approved"

  return (
    <Tabs value={tab} onValueChange={(v) => go(slug, v)} className="flex h-full min-h-0 flex-col gap-0">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-background px-3 py-2">
        <div className="flex items-center gap-2">
          <Clapperboard className="size-4 text-foreground" aria-hidden="true" />
          <h1 className="text-[14px] font-semibold tracking-tight">Cutting room</h1>
        </div>
        <span className="text-faint" aria-hidden="true">
          /
        </span>
        <Select value={slug ?? ""} onValueChange={(v) => go(v, tab)} disabled={!videos.length}>
          <SelectTrigger size="sm" className="max-w-56 min-w-36" aria-label="Video" data-testid="video-select">
            <SelectValue placeholder="No videos" />
          </SelectTrigger>
          <SelectContent>
            {videos.map((v) => (
              <SelectItem key={v.slug} value={v.slug} data-testid={`video-${v.slug}`}>
                {v.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <nav aria-label="Stages" className="min-w-0">
          <TabsList variant="line" className="h-8 gap-0">
            {TABS.map((t) => {
              const st = data && isStage(t.id) ? data.approvals[t.id] : null
              const open = data ? data.notes.filter((n) => n.tab === t.id && n.status === "open").length : 0
              return (
                <TabsTrigger
                  key={t.id}
                  value={t.id}
                  className="px-2.5 text-[13px]"
                  data-testid={`tab-${t.id}`}
                  data-status={st ?? undefined}
                  data-open-notes={open}
                  aria-label={`${t.label}${st ? `, ${STATUS_TEXT[st]}` : ""}${open ? `, ${plural(open, "open note")}` : ""}`}
                >
                  {st ? <StatusDot status={st} /> : null}
                  {t.label}
                  <Count n={open} label={plural(open, "open note")} />
                </TabsTrigger>
              )
            })}
          </TabsList>
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span className="text-[12px] text-muted-foreground" aria-live="polite" role="status" data-testid="save-state">
            {saveState}
          </span>
          {stage && data ? (
            <Button
              size="sm"
              variant={approvedNow ? "outline" : "default"}
              onClick={onApprove}
              disabled={!approvedNow && !canApprove(stage, data)}
              aria-pressed={approvedNow}
              title={approvedNow ? "Click to take the approval back" : undefined}
              data-testid="approve"
              data-stage={stage}
              data-status={status ?? undefined}
              className={approvedNow ? "border-ok/40 text-ok" : undefined}
            >
              {approvedNow ? (
                <>
                  <Check /> Approved
                </>
              ) : (
                APPROVE_LABEL[stage]
              )}
            </Button>
          ) : null}
        </div>
      </header>
      <p className="shrink-0 border-b border-border bg-background px-3 py-1.5 text-[12.5px] text-muted-foreground" data-testid="guide" role="note">
        {data ? GUIDE[tab](data) : ""}
      </p>
      <main className="min-h-0 flex-1 overflow-auto bg-border max-[960px]:overflow-auto">
        {!booted ? null : !data || !shell ? (
          <div className="h-full bg-background">
            <Empty title="No videos yet">Put your raw footage in the raw folder, then tell Claude which file to edit and what you want it to feel like.</Empty>
          </div>
        ) : (
          <ShellContext.Provider value={shell}>
            {TABS.map((t) => (
              <TabsContent key={t.id} value={t.id} className="h-full min-h-0 bg-background" data-testid={`panel-${t.id}`}>
                {t.id === tab ? <TabBody tab={t.id} data={data} key={`${slug}-${t.id}`} /> : null}
              </TabsContent>
            ))}
          </ShellContext.Provider>
        )}
      </main>
      <AlertDialog open={Boolean(confirm)} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent data-testid="approve-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Approve with open notes?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm ? `${plural(confirm.open, "note")} ${confirm.open === 1 ? "is" : "are"} still open on this tab.` : ""} Claude will not act on them unless you ask.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="approve-cancel">Keep reviewing</AlertDialogCancel>
            <AlertDialogAction
              data-testid="approve-anyway"
              onClick={() => {
                setConfirm(null)
                if (stage) approve(stage, true).catch(toastError)
              }}
            >
              Approve anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  )
}

function TabBody({ tab, data }: { tab: TabId; data: Bundle }) {
  switch (tab) {
    case "cut":
      return data.cuts ? <CutTab data={data} /> : <Empty title={data.words.length ? "No rough cut yet" : "Not transcribed yet"}>Ask Claude for a rough cut. It removes the dead air and filler words, then you fix the timing here.</Empty>
    case "storyboard":
      return <StoryboardTab data={data} />
    case "edit":
      return data.preview.exists ? <EditTab data={data} /> : <Empty title="Nothing built yet">Once you approve the cut and the storyboard, Claude builds each beat as its own clip and the whole edit plays here.</Empty>
    case "sound":
      return data.preview.exists ? <SoundTab data={data} /> : <Empty title="Nothing built yet">Sound comes last. Approve the edit first, then Claude adds effects and you hear them here.</Empty>
    case "library":
      return <LibraryTab />
  }
}
