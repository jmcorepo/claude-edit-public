// The data shapes shared by the tools, the server and the web app.
// Types only: importing this file pulls in no code, Node or otherwise.

import type { BeatAnchor, BeatBound, CutWord, Fps, FrameSeg, Segment, WordTiming } from "./timeline.ts";
import type { TakeLine } from "./takes.ts";

export type { BeatAnchor, BeatBound, BeatBoundsResult, CutWord, Fps, FpsInput, FrameSeg, Segment, WordTiming } from "./timeline.ts";

/** The review stages, in order. */
export type Stage = "cut" | "storyboard" | "edit" | "sound";

/** Where a stage stands: approved as it is now, approved then edited, or never approved. */
export type ApprovalState = "approved" | "changed" | "pending";

// ------------------------------------------------------------ video.json

/** What ffprobe says about a media file (lib/media.ts probe). */
export interface MediaInfo {
  width: number;
  height: number;
  rotation: number;
  /** As ffprobe writes it, e.g. "30000/1001". */
  fps: string;
  duration: number;
  videoCodec: string;
  pixFmt?: string;
  colorTransfer: string | null;
  colorPrimaries: string | null;
  hasAudio: boolean;
  audioCodec: string | null;
  audioChannels: number;
  sizeBytes: number;
}

/** The raw footage a video was started from. */
export interface VideoSource extends MediaInfo {
  file: string;
}

/** Where the output frame sits in the source: x and y 0..1, zoom 1..3. */
export interface Framing {
  x: number;
  y: number;
  zoom: number;
}

export interface Approval {
  hash: string;
  at: string;
}

export interface BuiltCut {
  hash: string;
  frames: number;
  at: string;
}

export interface BuiltFinal {
  /** Relative to the repo root, e.g. "final/demo.mp4". */
  file: string;
  at: string;
  loudness: number | null;
}

/** videos/<slug>/video.json */
export interface Video {
  slug: string;
  title: string;
  createdAt: string;
  updatedAt?: string;
  source: VideoSource;
  format: string;
  width: number;
  height: number;
  /** Output frame rate, e.g. "30000/1001". */
  fps: string;
  framing?: Framing;
  /**
   * The shape the cut footage is built at, when it is not the output frame:
   * a 16:9 shot letterboxed inside a 9:16 frame keeps 1920×1080 here.
   * Absent means the footage fills the frame (width × height).
   */
  footage?: { width: number; height: number };
  approvals?: Partial<Record<Stage, Approval>>;
  built?: { cut?: BuiltCut; final?: BuiltFinal };
  /** HyperFrames safe zone for `ve check`; defaults to "reels" for portrait. */
  safeZone?: string;
}

// ------------------------------------------------------------ transcript.json

/** A word as the transcriber writes it. */
export interface RawWord {
  i: number;
  text: string;
  start: number;
  end: number;
  /** Transcriber confidence. */
  p?: number;
}

/** A transcript word with its audio-refined bounds (`vs`/`ve`, voiced start and end, source seconds). */
export interface TranscriptWord extends RawWord, WordTiming {
  vs: number;
  ve: number;
}

/** videos/<slug>/transcript.json */
export interface Transcript {
  model?: string;
  language?: string;
  duration?: number;
  speechThreshold?: number;
  words: TranscriptWord[];
}

/** videos/<slug>/peaks.json: loudness per `hop` seconds, stored as dB + 90. */
export interface Peaks {
  hop: number;
  floor: number;
  db: number[];
}

// ------------------------------------------------------------ cuts.json

export interface RoughcutParams {
  maxPause?: number;
  removeFillers?: boolean;
}

/** videos/<slug>/cuts.json: the kept parts of the raw footage, in source seconds. */
export interface Cuts {
  segments: Segment[];
  /** Word indices dropped by hand (retakes, false starts). */
  dropped?: number[];
  /** Every word index the rough cut removed, fillers included. */
  removed?: number[];
  params?: RoughcutParams;
  editedByHand?: boolean;
  updatedAt?: string;
}

// ------------------------------------------------------------ storyboard.json

export interface StoryboardBeat extends BeatAnchor {
  title?: string;
  visual?: string;
  captions?: "on" | "off";
  /** Paths relative to the video folder, e.g. "stills/b01-1.jpg". */
  stills?: string[];
  /** Seconds from the start of the beat to capture stills at. */
  stillsAt?: number[];
  stillsMadeAt?: string;
}

/** videos/<slug>/storyboard.json */
export interface Storyboard {
  style?: string;
  beats: StoryboardBeat[];
}

// ------------------------------------------------------------ notes.json

export interface Note {
  id: string;
  tab: Stage;
  /** "source" for Cut-tab notes (raw footage seconds), "cut" for every other tab. */
  clock: "source" | "cut";
  t: number | null;
  beat: string | null;
  text: string;
  status: "open" | "done";
  reply: string | null;
  createdAt: string;
  doneAt?: string;
}

/** videos/<slug>/notes.json */
export interface NotesFile {
  notes: Note[];
}

// ------------------------------------------------------------ beats/manifest.json

export interface ManifestBeat {
  id: string;
  file: string;
  startFrame: number;
  endFrame: number;
  start: number;
  end: number;
  quality: string;
  cutHash: string;
  renderedAt: string;
}

/** A sound effect placed in the composition, in cut seconds. */
export interface SoundCue {
  id: string;
  src: string;
  start: number;
  end: number;
  volume?: number;
}

/** videos/<slug>/beats/manifest.json */
export interface Manifest {
  fps: string;
  totalFrames: number;
  cutHash: string;
  beats: ManifestBeat[];
  sound: SoundCue[];
  updatedAt?: string;
}

// ------------------------------------------------------------ captions.json

export interface CaptionStyle {
  enabled: boolean;
  maxWords: number;
  maxChars: number;
  pauseBreak: number;
  /** A comma always starts a new group. */
  commaBreak: boolean;
  /** Split a long phrase into near-equal groups instead of filling each group to the limit. */
  balance: boolean;
  hold: number;
  fontFamily: string;
  /**
   * CSS `src` for a family HyperFrames does not bundle, e.g. "local('Avenir Next')"
   * or "url('assets/fonts/x.woff2')". Empty means the family is a bundled one.
   */
  fontSrc: string;
  fontWeight: number;
  fontSize: number;
  minFontSize: number;
  maxWidth: number;
  uppercase: boolean;
  /** Keep the speaker's punctuation ("Surprisingly," "right?") instead of stripping it. */
  punctuation: boolean;
  color: string;
  activeColor: string;
  stroke: string;
  strokeWidth: number;
  shadow: string;
  bottom: number;
  pop: boolean;
  /** Each group appears this many px above its place and glides down into it (0: it just appears). */
  enterOffset: number;
  /** Seconds the glide into place takes. */
  enterDuration: number;
}

export interface CaptionGroup {
  id: string;
  start: number;
  end: number;
  words: { i: number; text: string; start: number; end: number }[];
}

// ------------------------------------------------------------ sfx/library.json

export interface SfxEntry {
  keep: boolean | null;
  description: string;
  duration: number | null;
  source: string;
}

export interface SfxLibraryFile {
  sounds: Record<string, SfxEntry>;
}

// ------------------------------------------------------------ derived state (lib/store.ts)

/** Everything computed from the cut. Never stored; recomputed on every read. */
export interface Derived {
  fps: Fps;
  frameSegs: FrameSeg[];
  totalFrames: number;
  cutHash: string;
  cutDuration: number;
  cutWords: CutWord[];
  /** One entry per transcript word: does it survive the cut. */
  kept: boolean[];
  beats: BeatBound[];
  droppedBeats: string[];
}

/** Every file for one video, as loadBundle reads it. */
export interface Bundle {
  video: Video;
  transcript: Transcript | null;
  cuts: Cuts | null;
  storyboard: Storyboard | null;
  notes: NotesFile;
  manifest: Manifest | null;
  derived: Derived;
}

// ------------------------------------------------------------ HTTP API (editor/server.ts)

/** GET /api/videos */
export interface VideoListItem {
  slug: string;
  title: string;
  duration: number;
  updatedAt: string;
}

/** A transcript word as the page sees it: `s`/`e` are the refined bounds in source seconds. */
export interface BundleWord {
  i: number;
  text: string;
  s: number;
  e: number;
}

export interface BundleBeat extends BeatBound {
  title: string;
  visual: string;
  captions: "on" | "off";
  stills: string[];
  stillsMadeAt: string | null;
  /** A clip exists for exactly this beat's frames on the current cut. */
  rendered: boolean;
  renderedAt: string | null;
}

/** GET /api/videos/:slug, and the reply to every write on a video. */
export interface VideoBundle {
  version: string;
  video: {
    slug: string;
    title: string;
    width: number;
    height: number;
    fps: string;
    framing: Framing;
    /** The shape the cut footage keeps: the frame's, or another shape letterboxed inside it. */
    footage: { width: number; height: number };
    source: { width: number; height: number; duration: number; name: string };
    final: BuiltFinal | null;
  };
  words: BundleWord[];
  /** Every attempt at each scripted line (takes.json), for the take picker. Empty when there is no takes.json. */
  takes: TakeLine[];
  cuts: { segments: Segment[]; editedByHand: boolean } | null;
  cut: { frameSegs: FrameSeg[]; totalFrames: number; duration: number; words: CutWord[]; footageBuilt: boolean };
  beats: BundleBeat[];
  droppedBeats: string[];
  notes: Note[];
  sound: SoundCue[];
  preview: { exists: boolean; current: boolean; at: number };
  proxyAt: number;
  approvals: Record<Stage, ApprovalState>;
}

/** GET /api/videos/:slug/version */
export interface VersionResponse {
  version: string;
}

/** GET /api/sfx */
export interface SfxItem {
  file: string;
  keep: boolean | null;
  description: string;
  duration: number | null;
  source: string;
}

/** One saved look or graphic in GET /api/library. */
export interface LibraryItem {
  id: string;
  name: string;
  description: string;
  tags: string[];
  preview: string | null;
  still: string | null;
  madeFor: string | null;
}

/** GET /api/library */
export interface LibraryResponse {
  styles: LibraryItem[];
  graphics: LibraryItem[];
}

/** PUT /api/videos/:slug/cuts */
export interface CutsRequest {
  segments: Segment[];
}

/** PUT /api/videos/:slug/framing */
export type FramingRequest = Framing;

/** POST /api/videos/:slug/notes */
export interface NoteCreateRequest {
  tab: Stage;
  text: string;
  t?: number | null;
  beat?: string | null;
}

/** PATCH /api/videos/:slug/notes/:id */
export interface NotePatchRequest {
  text?: string;
  status?: "open" | "done";
}

/** POST /api/videos/:slug/approve */
export interface ApproveRequest {
  stage: Stage;
  /** false withdraws the approval. */
  approved?: boolean;
}

/** PUT /api/sfx/:file */
export interface SfxKeepRequest {
  keep: boolean | null;
}

export interface OkResponse {
  ok: true;
}

/** Every API error. */
export interface ErrorResponse {
  error: string;
}

/** One entry of GET /api and of /llms.txt. */
export interface RouteDoc {
  method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  /** Shape of the JSON request body, if any. */
  body?: string;
  /** Shape of the response. */
  response: string;
  /** A curl example, for the routes an agent would call. */
  example?: string;
}
