import { useEffect, useState } from "react"
import { Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { api, toastError } from "@/lib/api"
import type { LibraryData, LibraryItem } from "@/types"

export function LibraryTab() {
  const [lib, setLib] = useState<LibraryData | null>(null)
  const [q, setQ] = useState("")

  useEffect(() => {
    api<LibraryData>("GET", "/api/library")
      .then(setLib)
      .catch((e) => {
        toastError(e)
        setLib({ styles: [], graphics: [] })
      })
  }, [])

  const query = q.trim().toLowerCase()
  const match = (i: LibraryItem) => !query || `${i.name} ${i.description} ${i.tags.join(" ")}`.toLowerCase().includes(query)

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4">
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or tag" aria-label="Search the library" className="pl-8" data-testid="library-search" />
        </div>
        <Group
          id="looks"
          title="Looks"
          items={lib?.styles.filter(match)}
          empty={query ? "No looks match that." : "No saved looks yet. When you like how a video turned out, tell Claude to save it as a look."}
        />
        <Group
          id="graphics"
          title="Graphics"
          items={lib?.graphics.filter(match)}
          empty={query ? "No graphics match that." : "No saved graphics yet. Each motion graphic Claude builds can be saved here and reused."}
        />
      </div>
    </ScrollArea>
  )
}

function Group({ id, title, items, empty }: { id: string; title: string; items: LibraryItem[] | undefined; empty: string }) {
  return (
    <section aria-labelledby={`lib-${id}`} className="flex flex-col gap-3">
      <h2 id={`lib-${id}`} className="text-[15px] font-semibold">
        {title} {items ? <span className="tabular text-[12px] font-normal text-subtle">{items.length}</span> : null}
      </h2>
      {!items ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : !items.length ? (
        <p className="rounded-lg border border-dashed border-faint p-6 text-center text-muted-foreground">{empty}</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {items.map((item) => (
            <li key={item.id}>
              <LibraryCard item={item} kind={id} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function LibraryCard({ item, kind }: { item: LibraryItem; kind: string }) {
  return (
    <Card className="gap-2 overflow-hidden rounded-lg border border-border bg-panel py-0 pb-3 shadow-none ring-0" data-testid={`library-${kind}-${item.id}`}>
      <div className="aspect-video bg-black">
        {item.preview ? (
          <video
            src={item.preview}
            poster={item.still ?? undefined}
            muted
            loop
            playsInline
            preload="none"
            controls
            aria-label={`Preview of ${item.name}`}
            className="size-full object-cover"
            onMouseEnter={(e) => e.currentTarget.play().catch(() => {})}
            onMouseLeave={(e) => e.currentTarget.pause()}
          />
        ) : item.still ? (
          <img src={item.still} alt={`Still of ${item.name}`} loading="lazy" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-[12px] text-subtle">No preview</div>
        )}
      </div>
      <div className="flex flex-col gap-1.5 px-3">
        <h3 className="font-semibold">{item.name}</h3>
        {item.description ? <p className="text-[12.5px] text-muted-foreground">{item.description}</p> : null}
        {item.tags.length ? (
          <p className="flex flex-wrap gap-1">
            {item.tags.map((t) => (
              <Badge key={t} variant="outline" className="text-muted-foreground">
                {t}
              </Badge>
            ))}
          </p>
        ) : null}
        <p className="text-[12px] text-subtle">Say “use {item.name}” in chat.</p>
      </div>
    </Card>
  )
}
