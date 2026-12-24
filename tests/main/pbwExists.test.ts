import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertPbwExists } from "../../src/main/pbwExists.js";

describe("assertPbwExists", () => {
  let dir: string;
  let file: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbw-exists-"));
    file = path.join(dir, "app.pbw");
    fs.writeFileSync(file, "x");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("resolves for an existing file", async () => {
    await expect(assertPbwExists(file)).resolves.toBeUndefined();
  });

  it('rejects with "file not found at <path>" for a missing path', async () => {
    const missing = path.join(dir, "gone.pbw");
    await expect(assertPbwExists(missing)).rejects.toThrow(`file not found at ${missing}`);
  });

  it("rejects for a directory", async () => {
    await expect(assertPbwExists(dir)).rejects.toThrow(`file not found at ${dir}`);
  });
});
