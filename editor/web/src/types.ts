// What the editor server's JSON API sends back (bundleFor() in editor/server.ts).
// File-level types come from the shared lib/types.ts; only the response shapes live here.

import type { FrameSeg, Framing, Note, Segment, SoundCue, Stage, ApprovalState } from "@lib/types.ts"
import type { TakeLine } from "@lib/takes.ts"

export type { ApprovalState, Framing, Note, Stage }
export type TabId = Stage | "library"

export interface VideoSummary {
  slug: string
  title: string
  duration: number
  updatedAt?: string
}

export interface Word {
  i: number
  text: string
  s: number
  e: number
}

export interface CutWord {
  i: number
  text: string
  start: number
  end: number
}

export interface Beat {
  id: string
  startFrame: number
  endFrame: number
  firstWord: number
  lastWord: number
  start: number
  end: number
  duration: number
  title: string
  visual: string
  captions: string
  stills: string[]
  stillsMadeAt: string | null
  rendered: boolean
  renderedAt: string | null
}

export type PlacedSound = Pick<SoundCue, "src" | "start"> & { volume?: number | null }

export interface Bundle {
  version: string
  video: {
    slug: string
    title: string
    width: number
    height: number
    fps: string
    framing: Framing
    /** The shape the cut footage keeps: the frame's, or another shape letterboxed inside it. */
    footage: { width: number; height: number }
    source: { width: number; height: number; duration: number; name: string }
    final: unknown
  }
  words: Word[]
  /** Every attempt at each scripted line, for the take picker. Empty when there is no takes.json. */
  takes: TakeLine[]
  cuts: { segments: Segment[]; editedByHand: boolean } | null
  cut: { frameSegs: FrameSeg[]; totalFrames: number; duration: number; words: CutWord[]; footageBuilt: boolean }
  beats: Beat[]
  droppedBeats: string[]
  notes: Note[]
  sound: PlacedSound[]
  preview: { exists: boolean; current: boolean; at: number }
  proxyAt: number
  approvals: Record<Stage, ApprovalState>
}

export interface SfxItem {
  file: string
  keep: boolean | null
  description: string
  duration: number | null
  source: string
}

export interface LibraryItem {
  id: string
  name: string
  description: string
  tags: string[]
  preview: string | null
  still: string | null
  madeFor: string | null
}

export interface LibraryData {
  styles: LibraryItem[]
  graphics: LibraryItem[]
}
