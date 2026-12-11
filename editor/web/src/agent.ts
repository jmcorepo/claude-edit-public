// A small tool surface for agents. The mounted tab fills in what it can do;
// every handler is the same function the buttons call.
//
// If the browser offers WebMCP (navigator.modelContext), the tools are
// registered there. The same object is also at window.cuttingRoom.

import type { Stage } from "@/types"

export interface AgentBridge {
  /** Move the playhead. Cut tab: seconds of raw footage. Other tabs: seconds of the edit. */
  seek?(t: number): void
  cutWords?(from: number, to: number): void
  restoreWords?(from: number, to: number): void
  setPieceBounds?(index: number, start: number, end: number): void
  addNote?(text: string, opts?: { t?: number | null; beat?: string | null }): Promise<void>
  approve?(stage: Stage, approved: boolean): Promise<void>
  state?(): unknown
}

export const bridge: AgentBridge = {}

interface ToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  execute(input: Record<string, unknown>): Promise<{ content: { type: "text"; text: string }[] }>
}

type ModelContext = {
  registerTool?(tool: ToolDef): unknown
  provideContext?(ctx: { tools: ToolDef[] }): unknown
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], run: (input: Record<string, unknown>) => Promise<string> | string): ToolDef {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required },
    async execute(input) {
      try {
        return text(await run(input ?? {}))
      } catch (e) {
        return text(`Error: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
  }
}

function need<K extends keyof AgentBridge>(key: K, where: string): NonNullable<AgentBridge[K]> {
  const fn = bridge[key]
  if (!fn) throw new Error(`Not available here. Open the ${where} first.`)
  return fn as NonNullable<AgentBridge[K]>
}

const num = { type: "number" }
const int = { type: "integer" }

export function registerAgentTools() {
  ;(window as unknown as { cuttingRoom: AgentBridge }).cuttingRoom = bridge
  const mc = (navigator as unknown as { modelContext?: ModelContext }).modelContext
  if (!mc) return
  const tools: ToolDef[] = [
    tool("get_state", "Describe the open video and tab: kept pieces, words, beats, notes and approvals.", {}, [], () => JSON.stringify(bridge.state?.() ?? null)),
    tool("seek", "Move the playhead. On the Cut tab t is seconds of raw footage; on Edit and Sound it is seconds of the edit.", { t: num }, ["t"], ({ t }) => {
      need("seek", "Cut, Edit or Sound tab")(Number(t))
      return `Playhead at ${t}s`
    }),
    tool("cut_words", "Cut transcript words from..to (inclusive word indexes, as in data-testid word-<i>). Cut tab only.", { from: int, to: int }, ["from", "to"], ({ from, to }) => {
      need("cutWords", "Cut tab")(Number(from), Number(to))
      return `Cut words ${from} to ${to}`
    }),
    tool("restore_words", "Put transcript words from..to back into the cut. Cut tab only.", { from: int, to: int }, ["from", "to"], ({ from, to }) => {
      need("restoreWords", "Cut tab")(Number(from), Number(to))
      return `Restored words ${from} to ${to}`
    }),
    tool("set_piece_bounds", "Set a kept piece's start and end in raw-footage seconds. index is the piece number (data-testid piece-<index>). Cut tab only.", { index: int, start: num, end: num }, ["index", "start", "end"], ({ index, start, end }) => {
      need("setPieceBounds", "Cut tab")(Number(index), Number(start), Number(end))
      return `Piece ${index} is now ${start}s to ${end}s`
    }),
    tool("add_note", "Add a note on the current stage tab. Defaults to the playhead's moment and beat.", { text: { type: "string" }, t: num, beat: { type: "string" } }, ["text"], async ({ text: body, t, beat }) => {
      await need("addNote", "Cut, Storyboard, Edit or Sound tab")(String(body), { t: t === undefined ? undefined : Number(t), beat: beat === undefined ? undefined : String(beat) })
      return "Note added"
    }),
    tool("approve_stage", "Approve a stage (cut, storyboard, edit or sound), or take the approval back with approved=false.", { stage: { type: "string", enum: ["cut", "storyboard", "edit", "sound"] }, approved: { type: "boolean" } }, ["stage"], async ({ stage, approved }) => {
      await need("approve", "editor")(stage as Stage, approved !== false)
      return approved === false ? `Took back the ${stage} approval` : `Approved ${stage}`
    }),
  ]
  try {
    if (mc.registerTool) for (const t of tools) mc.registerTool(t)
    else mc.provideContext?.({ tools })
  } catch (e) {
    console.warn("Could not register WebMCP tools", e)
  }
}
