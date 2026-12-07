import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("indexes a WinIR v3 report from either entry point", async () => {
  const dir = await mkdtemp(join(tmpdir(), "winir-"));
  const file = join(dir, "report.json");
  const run = (input: string) => Bun.spawnSync([process.execPath, "apps/cli/index.ts", input]);
  try {
    const sources = [0, 1, -1].map((badge, i) => ({
      path: `system/${i}.txt`, render: "future-view", badge, extra: true,
    }));
    await Bun.write(file, JSON.stringify({ config_name: "Example", renderer_version: 3, sources }));
    for (const input of [dir, file]) {
      const result = run(input);
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toEqual({
        config_name: "Example",
        sources: sources.map((s, i) => ({ ...s, status: ["passed", "failed", "skipped"][i] })),
      });
    }
    for (const invalid of ["{", '{"renderer_version":4,"sources":[]}', '{"renderer_version":3,"sources":[{}]}']) {
      await Bun.write(file, invalid);
      expect(run(file).exitCode).toBe(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the README demo reports a successful service inventory collection", () => {
  const demo = Bun.spawnSync([process.execPath, "apps/cli/index.ts", "examples/service-inventory"]);
  expect(demo.exitCode).toBe(0);
  expect(JSON.parse(demo.stdout.toString()).sources).toMatchObject([
    { path: "system/services.csv", status: "passed", render: "csv-table" },
  ]);
});
