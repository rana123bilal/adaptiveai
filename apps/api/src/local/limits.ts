import { RequestError } from '../http';

export const LOCAL_REQUESTS_PER_MINUTE = 6;
export const LOCAL_REQUESTS_PER_HOUR = 30;

/** Process-local protection for a single developer. This is not a durable quota. */
export class LocalRequestLimiter {
  private active = false;
  private starts: number[] = [];

  acquire(now = Date.now()): () => void {
    if (this.active) throw new RequestError(429, 'LOCAL_BUSY', 'A local Gemini request is already running.');
    this.starts = this.starts.filter((time) => time > now - 3_600_000);
    if (
      this.starts.length >= LOCAL_REQUESTS_PER_HOUR ||
      this.starts.filter((time) => time > now - 60_000).length >= LOCAL_REQUESTS_PER_MINUTE
    ) {
      throw new RequestError(
        429,
        'LOCAL_RATE_LIMITED',
        'The local request limit has been reached. Try again later.',
      );
    }
    this.starts.push(now);
    this.active = true;
    let released = false;
    return () => {
      if (!released) {
        this.active = false;
        released = true;
      }
    };
  }
}
