// The `ve` command list. One copy, printed by `node tools/ve.ts help` and
// turned into the command table in the editor server's /llms.txt.

export const VE_HELP = `ve: edit a video step by step

  new <name> <footage> [--title T] [--format 9x16|16x9|1x1|4x5] [--footage 16x9]
                         start a video from a raw file (a path, or a file in raw/);
                         --footage keeps the shot at that shape, letterboxed in the frame
  transcribe <name>      every word with its time
  words <name> [--beat ID] [--from N --to M] [--json]
                         read the transcript by word number
  roughcut <name> [--drop 12-18,40] [--max-pause 0.4] [--keep-fillers] [--force]
                         build the automatic rough cut
  drop <name> <words>    cut words out (retakes, false starts), keeping hand trims
  restore <name> <words> put words back
  tighten <name> [--lead 0.03] [--tail 0.05]
                         trim every piece to its speech, so cuts land right where the speaker starts and stops
  cut <name>             build the cut footage the graphics sit on
  sync <name>            bring the composition in step with the cut and storyboard
  stills <name> [--beats b01,b02]
                         capture storyboard stills for each beat
  check <name>           lint and layout-check the composition
  render <name> [--beats b02,b05 | --all] [--quality draft|looks|delivery]
                         render beats as their own clips, then stitch the preview
  stitch <name>          join the beat clips into preview.mp4
  final <name> [--name FILE] [--gpu] [--force] [--crf N]
                         full-quality render into final/ (--crf 10 for an even cleaner master; default 15)
  notes <name> [--all] [--json]         list review notes
  notes <name> done <id> <what changed> close a note
  status <name>          where the video stands
  list                   every video
  copy <name> <new>      duplicate a video to make a variant
  hf <name> -- <args>    run HyperFrames inside the video's composition
  sfx-init               copy the starter sound effects into sfx/
`;

export interface VeCommand {
  usage: string;
  description: string;
}

/** The commands in VE_HELP as rows: usage and what it does. */
export function veCommands(help: string = VE_HELP): VeCommand[] {
  const out: VeCommand[] = [];
  const lines = help.split("\n").slice(1);
  const continuation = (line: string | undefined) => line !== undefined && /^ {6,}\S/.test(line);
  lines.forEach((line, k) => {
    if (!line.trim()) return;
    const last = out[out.length - 1];
    if (continuation(line) && last && !last.description) {
      last.description = line.trim();
      return;
    }
    const m = line.match(/^ {2}(\S.*?)(?: {2,}(\S.*))?$/);
    if (!m) return;
    let usage = m[1]!.trim();
    let description = (m[2] ?? "").trim();
    // A usage that fills its column is followed by a single space, not two.
    const tight = !description && !continuation(lines[k + 1]) ? line.match(/^ {2}(.*[>\]]) (\S.*)$/) : null;
    if (tight) {
      usage = tight[1]!.trim();
      description = tight[2]!.trim();
    }
    out.push({ usage, description });
  });
  return out;
}
