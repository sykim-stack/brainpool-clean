export interface VoiceTranscriptState {
  segments: string[];
  interim: string;
}

export interface VoiceResult {
  transcript: string;
  isFinal: boolean;
}

export function cleanTranscript(value: unknown): string;
export function isRevisionOf(previous: string, next: string): boolean;
export function mergeFinalSegment(segments: string[], rawNext: string): string[];
export function createVoiceTranscriptState(): VoiceTranscriptState;
export function applyVoiceResults(
  state: VoiceTranscriptState,
  results: VoiceResult[]
): VoiceTranscriptState;
export function getVoiceTranscript(
  state: VoiceTranscriptState,
  includeInterim: boolean
): string;
