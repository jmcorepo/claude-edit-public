import { toast } from "sonner"

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    // An empty or non-JSON body; the status decides.
  }
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? `The editor server answered ${res.status}`)
  return data as T
}

/** 0:07.3, or 1:02:07.3 past an hour. */
export function fmtTime(t: number | null | undefined, digits = 1): string {
  if (t === null || t === undefined || !Number.isFinite(t)) return "–"
  const neg = t < 0
  t = Math.abs(t)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = (t % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, "0")
  return `${neg ? "-" : ""}${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${s}`
}

export const mediaUrl = (slug: string, file: string, stamp?: number | string | null) =>
  `/media/${encodeURIComponent(slug)}/${file}${stamp ? `?v=${stamp}` : ""}`

export const fileLabel = (src: string | null | undefined) =>
  String(src ?? "")
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "")

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function toastError(e: unknown, prefix = "") {
  toast.error(`${prefix}${errorText(e)}`)
}

export const round3 = (x: number) => Math.round(x * 1000) / 1000

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
