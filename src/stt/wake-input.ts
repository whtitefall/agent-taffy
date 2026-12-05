import { encodeWav, type SttInput, type SttProvider } from "./index.js";

export interface AcousticWake {
  keyword: string;
  startSeconds: number;
  endSeconds: number;
}
export interface WakeDetector {
  detect(input: Pick<SttInput, "samples" | "sampleRate">): Promise<AcousticWake | null>;
}

/** Ignore isolated phone fragments and silence when checking a prefix or tail. */
function hasSpeech(samples: Float32Array, sampleRate: number): boolean {
  const size = Math.max(1, Math.round(sampleRate * 0.02));
  const levels: number[] = [];
  for (let at = 0; at < samples.length; at += size) {
    const end = Math.min(at + size, samples.length);
    let sum = 0;
    for (let i = at; i < end; i++) sum += samples[i]! ** 2;
    levels.push(Math.sqrt(sum / (end - at)));
  }
  const peak = Math.max(0, ...levels);
  const threshold = Math.max(0.004, Math.min(0.015, peak * 0.2));
  return levels.filter((rms) => rms > threshold).length * 0.02 >= 0.18;
}

const GREETING = /^(?:嘿|喂|哎|诶|欸|嗨|哈喽|你好|hey|hi|hello|哦|噢|啊|呀|那个)*$/;
function onlyGreeting(text: string): boolean {
  // Unknown/empty ASR output cannot establish that earlier speech was a greeting.
  return !!text.trim() && GREETING.test(text.replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase());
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
    // Near the beginning does not mean the name was used to call her. Validate
    // earlier speech ("我觉得塔菲…" is a mention), excluding the first phone's margin.
    const prefixEnd = Math.max(0, Math.floor((wake.startSeconds - 0.08) * input.sampleRate));
    const prefix = input.samples.slice(0, prefixEnd);
    if (hasSpeech(prefix, input.sampleRate)) {
      const prefixText = await stt.transcribe({
        samples: prefix, sampleRate: input.sampleRate, wav: encodeWav(prefix, input.sampleRate),
      });
      if (!onlyGreeting(prefixText)) return { text: await stt.transcribe(input) };
    }
    const offset = Math.min(input.samples.length, Math.ceil(wake.endSeconds * input.sampleRate));
    const samples = input.samples.slice(offset);
    const text = hasSpeech(samples, input.sampleRate)
      ? await stt.transcribe({ samples, sampleRate: input.sampleRate, wav: encodeWav(samples, input.sampleRate) })
      : "";
    return { text, wakeWord: wake.keyword };
  }
  return { text: await stt.transcribe(input) };
}
