/** One source file of the parent app and the testIDs it already renders. */
export interface AppMapEntry {
  path: string;
  testIds: string[];
}

const MAX_IDS = 80;

/** Per file, so one component-heavy file cannot crowd out the screen that holds the opener buttons. */
const MAX_PER_FILE = 20;

const TEST_ID =
  /testID\s*=\s*(?:"([^"\n]{1,60})"|'([^'\n]{1,60})'|\{\s*(?:"([^"\n]{1,60})"|'([^'\n]{1,60})'|`([^`\n]{1,60})`)\s*\})/g;

/** What the test set accepts for an id (see tests.ts), plus `{n}` for a runtime value inside a template. */
const ID_SHAPE = /^[a-z][a-z0-9{}-]{0,39}$/;

/**
 * The parent app's existing testIDs per file, read from source text. It lets the blind test writer reach a
 * screen through controls that already exist (a home button that opens it) without ever seeing code.
 * Template ids keep their shape with `${...}` shown as `{n}`. Counts are capped; only ids, never source text.
 */
export function appMap(files: readonly { path: string; bytes: Uint8Array }[]): AppMapEntry[] {
  const entries: AppMapEntry[] = [];
  let total = 0;

  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!/\.tsx$/.test(file.path) || total >= MAX_IDS) {
      continue;
    }

    const ids = new Set<string>();

    for (const match of Buffer.from(file.bytes).toString("utf8").matchAll(TEST_ID)) {
      const id = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]!).replace(
        /\$\{[^}]*\}/g,
        "{n}",
      );

      if (ID_SHAPE.test(id)) {
        ids.add(id);
      }
    }

    if (ids.size) {
      const list = [...ids].slice(0, Math.min(MAX_PER_FILE, MAX_IDS - total));

      total += list.length;
      entries.push({ path: `user-app/${file.path}`, testIds: list });
    }
  }

  return entries;
}
