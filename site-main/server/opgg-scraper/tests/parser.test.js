import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { parseOpgg } from "../src/lib/parser.js";
import nd from "./fixtures/nextdata.json";
describe("parser", () => {
    it("parses NEXT_DATA-like payload", async () => {
        const body = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nd)}</script>`;
        const p = await parseOpgg({ url: "https://euw.op.gg/..", body, source: "html" });
        expect(p?.rankedSolo?.tier).toBe("EMERALD");
        expect(p?.topChampions?.[0]?.champion.name).toBe("Talon");
    });
    it("parses HTML anchors", async () => {
        const html = await fs.readFile(path.join(__dirname, "fixtures/profile.html"), "utf8");
        const p = await parseOpgg({ url: "https://euw.op.gg/..", body: html, source: "html" });
        expect(p?.rankedSolo?.division).toBe("II");
        expect(p?.topChampions?.length).toBeGreaterThanOrEqual(3);
    });
});
