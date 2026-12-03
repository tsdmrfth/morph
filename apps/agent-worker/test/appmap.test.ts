import assert from "node:assert/strict";
import test from "node:test";
import { appMap } from "../src/appmap.ts";

const file = (path: string, text: string) => ({ path, bytes: Buffer.from(text) });

test("existing testIDs are listed per tsx file, templates keep their shape", () => {
  const map = appMap([
    file("src/screens/HomeScreen.tsx", '<Pressable testID="home-notes-button" />'),
    file(
      "src/screens/NotesScreen.tsx",
      "<View testID={`note-row-${index}`} /><Text testID='notes-empty' />",
    ),
    file("src/notesStorage.ts", 'const testID="x"'),
  ]);

  assert.deepEqual(map, [
    { path: "user-app/src/screens/HomeScreen.tsx", testIds: ["home-notes-button"] },
    { path: "user-app/src/screens/NotesScreen.tsx", testIds: ["note-row-{n}", "notes-empty"] },
  ]);
});

test("odd ids are skipped and a legacy parent without testIDs gives an empty map", () => {
  assert.deepEqual(appMap([file("src/App.tsx", '<View testID="Bad Id!" />')]), []);
  assert.deepEqual(appMap([]), []);
});

test("more id forms are read, ids the test set would reject are skipped", () => {
  const map = appMap([
    file(
      "src/screens/A.tsx",
      `<A testID = "one" /><B testID={'two'} /><C testID={"three"} /><D testID="Upper" /><E testID="${"x".repeat(41)}" /><F testID="9lives" />`,
    ),
  ]);

  assert.deepEqual(map[0]!.testIds, ["one", "two", "three"]);
});

test("one file cannot crowd out the others", () => {
  const many = Array.from({ length: 50 }, (_, i) => `<V testID="c-${i}" />`).join("");

  const map = appMap([
    file("src/components/Big.tsx", many),
    file("src/screens/Home.tsx", '<P testID="home-notes-button" />'),
  ]);

  assert.equal(map[0]!.testIds.length, 20);
  assert.deepEqual(map[1]!.testIds, ["home-notes-button"]);
});

test("the test writer is told about navigation, existingApp and shifting list indexes", async () => {
  const { TEST_PROFILE } = await import("../src/profiles.ts");

  for (const part of [
    "existingApp",
    "{n}",
    "shifts the row indexes",
    "by its text",
    "different items to be equal",
    "whose handler is a function",
  ]) {
    assert.ok(TEST_PROFILE.systemPrompt.includes(part), part);
  }
});
