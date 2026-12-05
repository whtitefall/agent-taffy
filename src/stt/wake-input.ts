import { encodeWav, type SttInput, type SttProvider } from "./index.js";

export interface AcousticWake {
  keyword: string;
  startSeconds: number;
  endSeconds: number;
}
export interface WakeDetector {
  detect(input: Pick<SttInput, "samples" | "sampleRate">): Promise<AcousticWake | null>;
}

/** The final keyword phone can overlap this tail; require actual command speech. */
function hasCommandSpeech(samples: Float32Array, sampleRate: number): boolean {
  const size = Math.max(1, Math.round(sampleRate * 0.02));
  const levels: number[] = [];
  for (let at = 0; at < samples.length; at += size) {
    const end = Math.min(at + size, samples.length);
    let sum = 0;
    for (let i = at; i < end; i++) sum += samples[i]! ** 2;
    levels.push(Math.sqrt(sum / (end - at)));
  }
  const peak = Math.max(0, ...levels);
  const threshold = Math.max(0.006, Math.min(0.015, peak * 0.2));
  return levels.filter((rms) => rms > threshold).length * 0.02 >= 0.18;
}

/** Detect the name from sound; transcribe only the words after it, when present. */
export async function transcribeWithWake(
  input: SttInput,
  stt: Pick<SttProvider, "transcribe">,
  detector?: WakeDetector,
): Promise<{ text: string; wakeWord?: string }> {
  const wake = await detector?.detect(input);
  // Accept a call near the beginning, including a brief greeting. A mention of
  // Taffy late in a conversation must not open the follow-up window.
  if (wake?.keyword === "塔菲" && Number.isFinite(wake.startSeconds) && Number.isFinite(wake.endSeconds) &&
      wake.startSeconds >= 0 && wake.startSeconds <= 1.2 && wake.endSeconds > wake.startSeconds) {
    const offset = Math.min(input.samples.length, Math.ceil(wake.endSeconds * input.sampleRate));
    const samples = input.samples.slice(offset);
    const text = hasCommandSpeech(samples, input.sampleRate)
      ? await stt.transcribe({ samples, sampleRate: input.sampleRate, wav: encodeWav(samples, input.sampleRate) })
      : "";
    return { text, wakeWord: wake.keyword };
  }
  return { text: await stt.transcribe(input) };
}
