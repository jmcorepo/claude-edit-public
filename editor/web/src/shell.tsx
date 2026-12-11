// Shared plumbing between the shell and the mounted tab.

import { createContext, useContext, useEffect, useState, type RefObject } from "react"
import type { Bundle } from "@/types"

/** What a mounted tab offers the shell: shortcuts, a pending save to wait for, unsaved edits. */
export interface ViewHandle {
  keys?(e: KeyboardEvent): boolean
  flush?(): Promise<unknown>
  isDirty?(): boolean
}

export interface ShellApi {
  slug: string
  /** Fetch the bundle again and hand it to the tab. */
  reload(): Promise<void>
  /** Take a bundle the tab got from its own save. */
  adopt(data: Bundle): void
  setSaveState(text: string): void
  view: RefObject<ViewHandle | null>
}

export const ShellContext = createContext<ShellApi | null>(null)

export function useShell(): ShellApi {
  const shell = useContext(ShellContext)
  if (!shell) throw new Error("useShell must be used inside the shell")
  return shell
}

/** Register the tab's shortcuts and save hooks while it is mounted. */
export function useViewHandle(handle: ViewHandle) {
  const { view } = useShell()
  useEffect(() => {
    view.current = handle
    return () => {
      if (view.current === handle) view.current = null
    }
  }, [view, handle])
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setMatch(mq.matches)
    mq.addEventListener("change", on)
    on()
    return () => mq.removeEventListener("change", on)
  }, [query])
  return match
}

/**
 * One <video> element for the life of a tab. It is created outside React so a
 * layout change (narrow to wide) moves the same element instead of reloading it.
 */
export function useVideoElement(src: string): HTMLVideoElement {
  const [video] = useState(() => {
    const v = document.createElement("video")
    v.playsInline = true
    v.preload = "auto"
    v.dataset.testid = "video"
    return v
  })
  useEffect(() => {
    if (video.getAttribute("src") !== src) video.src = src
  }, [video, src])
  useEffect(
    () => () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    },
    [video],
  )
  return video
}

/** Re-render on the video's play and pause. */
export function usePaused(video: HTMLVideoElement): boolean {
  const [paused, setPaused] = useState(video.paused)
  useEffect(() => {
    const on = () => setPaused(video.paused)
    video.addEventListener("play", on)
    video.addEventListener("pause", on)
    return () => {
      video.removeEventListener("play", on)
      video.removeEventListener("pause", on)
    }
  }, [video])
  return paused
}

/** Run a callback every animation frame while mounted. */
export function useFrameLoop(fn: () => void) {
  useEffect(() => {
    let raf = 0
    const loop = () => {
      fn()
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [fn])
}
