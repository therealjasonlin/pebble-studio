import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertMainSender, setMainWindowGetter } from "../../src/main/mainSender.js";

const frame = { id: 1 };
const main = { webContents: { mainFrame: frame } };

afterEach(() => setMainWindowGetter(() => null));

describe("shared assertMainSender", () => {
  it("accepts only the main window's top frame", () => {
    setMainWindowGetter(() => main as never);
    expect(() => assertMainSender({ senderFrame: frame } as never)).not.toThrow();
    expect(() => assertMainSender({ senderFrame: { id: 2 } } as never)).toThrow(/rejected sender/);
    expect(() => assertMainSender({ senderFrame: null } as never)).toThrow(/rejected sender/);
  });
  it("rejects everything before the main window exists", () => {
    expect(() => assertMainSender({ senderFrame: frame } as never)).toThrow(/rejected sender/);
  });
  it("ipc.ts and index.ts import it instead of defining their own", () => {
    for (const f of ["ipc.ts", "index.ts"]) {
      const src = readFileSync(join(__dirname, "../../src/main", f), "utf8");
      expect(src, f).toMatch(/import \{[^}]*\bassertMainSender\b[^}]*\} from "\.\/mainSender\.js"/);
      expect(src, f).not.toMatch(/const assertMainSender\s*=/);
    }
  });
});
