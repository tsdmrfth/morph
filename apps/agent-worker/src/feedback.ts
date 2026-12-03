export const FEEDBACK_LIMIT = 8000;

interface Entry {
  stage: string;
  text: string;
  attempts: number[];
}

/**
 * Validation feedback accumulated across attempts. Identical findings collapse into one entry that lists
 * every attempt they appeared in (a repeat is itself a signal), and the most recent entries win when the
 * rendered text has to fit the size limit.
 */
export class FeedbackLog {
  private readonly entries: Entry[] = [];

  add(stage: string, attempt: number, text: string) {
    const index = this.entries.findIndex((entry) => entry.stage === stage && entry.text === text);

    if (index === -1) {
      this.entries.push({ stage, text, attempts: [attempt] });

      return;
    }

    const [entry] = this.entries.splice(index, 1);
    entry!.attempts.push(attempt);
    this.entries.push(entry!);
  }

  /** Valid JSON of at most `limit` characters, oldest entries dropped first. */
  render(limit: number = FEEDBACK_LIMIT): string {
    const entries = [...this.entries];

    const encode = (list: Entry[]) =>
      JSON.stringify(list.map(({ stage, text, attempts }) => ({ stage, attempts, detail: text })));

    while (entries.length > 1 && encode(entries).length > limit) {
      entries.shift();
    }

    let output = encode(entries);

    if (output.length > limit && entries.length === 1) {
      // A single oversized finding: largest prefix that still fits once JSON-escaped.
      const only = entries[0]!;
      let low = 0;
      let high = only.text.length;

      while (low < high) {
        const mid = Math.ceil((low + high) / 2);

        if (encode([{ ...only, text: only.text.slice(0, mid) }]).length <= limit) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }

      output = encode([{ ...only, text: only.text.slice(0, low) }]);
    }

    return output.length > limit ? "" : output;
  }
}
