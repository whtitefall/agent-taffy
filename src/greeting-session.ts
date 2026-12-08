import { randomUUID } from "node:crypto";

interface Options {
  next: () => { text: string };
  canOffer: () => boolean;
  speak: (text: string, token: string) => void;
  stopSpeech: () => void;
  token?: () => string;
}
interface Offer { token: string; text: string }

/** A renderer accepts only while idle; stale acknowledgements/cancels own no speech. */
export class OpeningGreetingSession {
  private pending: Offer | null = null;
  private active: string | null = null;

  constructor(private readonly options: Options) {}

  offer(): Offer | null {
    this.pending = null;
    if (!this.options.canOffer()) return null;
    try {
      const { text } = this.options.next();
      const token = (this.options.token ?? randomUUID)();
      if (!text.trim() || !token) return null;
      return this.pending = { token, text };
    } catch { return null; }
  }

  accept(token: unknown): boolean {
    if (typeof token !== "string" || this.pending?.token !== token) return false;
    const offer = this.pending;
    this.pending = null;
    if (!this.options.canOffer()) return false;
    this.options.speak(offer.text, token);
    // speak starts by invalidating prior speech synchronously. Own this greeting
    // afterward so a later hide/cancel can still abort model loading or playback.
    this.active = token;
    return true;
  }

  cancel(token?: unknown): void {
    if (token === undefined || this.pending?.token === token) this.pending = null;
    if (this.active !== null && (token === undefined || this.active === token)) {
      this.active = null;
      this.options.stopSpeech();
    }
  }

  /** Generic speech cancellation must not recursively stop a newer normal reply. */
  invalidate(): string | null {
    const token = this.active;
    this.pending = null;
    this.active = null;
    return token;
  }
}
