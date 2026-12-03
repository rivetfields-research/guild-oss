import { describe, expect, it } from "vitest";
import { createWindowsTestShards } from "../../scripts/lib/ci-windows-test-plan.mts";

const command = "node scripts/test-projects.mts";

function packageScripts(files: string[]) {
  const middle = Math.ceil(files.length / 2);
  return {
    "test:windows:ci:1": `${command} ${files.slice(0, middle).join(" ")}`,
    "test:windows:ci:2": `${command} ${files.slice(middle).join(" ")}`,
  };
}

describe("Windows CI whole-file placement", () => {
  it.each([
    {
      label: "unmeasured project",
      files: Array.from({ length: 24 }, (_, index) => `src/native/case-${index}.test.ts`),
      together: true,
    },
    {
      label: "rounded budget",
      files: [
        "extensions/msteams/src/messenger.test.ts",
        ...Array.from(
          { length: 101 },
          (_, index) => `extensions/msteams/src/rounding-${index}.test.ts`,
        ),
      ],
      together: false,
    },
  ])(
    "places every file at the $label boundary regardless of input order",
    ({ files, together }) => {
      const shards = createWindowsTestShards(packageScripts(files));
      expect(shards.flatMap((shard) => shard.targets).toSorted()).toEqual(files.toSorted());
      if (together) {
        expect(shards).toHaveLength(1);
      }
      expect(createWindowsTestShards(packageScripts(files.toReversed()))).toEqual(shards);
      expect(shards.every((shard) => shard.predicted_seconds < 420)).toBe(true);
    },
  );

  it.each([
    { "test:windows:ci:1": `${command} src/first.test.ts` },
    {
      ...packageScripts(["src/first.test.ts", "src/second.test.ts"]),
      "test:windows:ci:1":
        "node --import ./scripts/tsx.mjs scripts/test-projects.mts src/first.test.ts",
    },
    {
      ...packageScripts(["src/first.test.ts", "src/second.test.ts"]),
      "test:windows:ci:1": `echo ignored && ${command} src/first.test.ts`,
    },
    packageScripts(["src/repeated.test.ts", "src/repeated.test.ts"]),
    packageScripts(["src/first.test.ts", "src/*.test.ts"]),
    packageScripts(["src/first.test.ts", "src/second.test.ts --testNamePattern=partial"]),
  ])("refuses an incomplete or filtered package inventory", (scripts) => {
    expect(() => createWindowsTestShards(scripts)).toThrow(/Windows CI/u);
  });
});
