import type { ReactNode } from "react"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { useMediaQuery } from "@/shell"

interface Props {
  id: string
  viewer: ReactNode
  center: ReactNode
  inspector: ReactNode
  timeline?: ReactNode
}

const pane = "h-full min-h-0 overflow-hidden bg-panel"

/**
 * Viewer top left, transcript or beats top centre, inspector on the right,
 * timeline docked across the bottom. In a narrow pane the columns stack and the page scrolls.
 */
export function EditorLayout({ id, viewer, center, inspector, timeline }: Props) {
  const narrow = useMediaQuery("(max-width: 960px)")

  if (narrow) {
    return (
      <div className="flex flex-col gap-px bg-border" data-layout="stacked">
        <div className="h-[min(70vh,560px)] bg-panel p-3">{viewer}</div>
        {timeline ? <div className="bg-panel">{timeline}</div> : null}
        <div className="max-h-[70vh] min-h-64 overflow-hidden bg-panel">{center}</div>
        <div className="h-[520px] bg-panel">{inspector}</div>
      </div>
    )
  }

  const top = (
    <ResizablePanelGroup orientation="horizontal" id={`${id}-columns`}>
      <ResizablePanel id={`${id}-viewer`} defaultSize="34" minSize={240}>
        <div className={`${pane} p-3`}>{viewer}</div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id={`${id}-center`} defaultSize="38" minSize={220}>
        <div className={pane}>{center}</div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id={`${id}-inspector`} defaultSize="28" minSize={240}>
        <div className={pane}>{inspector}</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )

  if (!timeline) return <div className="h-full min-h-0">{top}</div>

  return (
    <ResizablePanelGroup orientation="vertical" id={`${id}-rows`} className="h-full min-h-0">
      <ResizablePanel id={`${id}-top`} minSize={260}>
        {top}
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id={`${id}-timeline`} defaultSize={260} minSize={150}>
        <div className={`${pane} overflow-auto`}>{timeline}</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
