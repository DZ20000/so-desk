import { describe, expect, it } from "vitest";
import { fitResponsePage, jsonResponseSize, mcpPrimaryResponse } from "../src/response-budget.js";

describe("complete MCP response budgeting", () => {
  it("counts UTF-8, JSON escapes, pretty text and the structured copy", () => {
    const value = { tasks: [{ title: '中文 👩‍💻 "quote" \\ path\nnext', summary: "文".repeat(300) }] };
    const envelope = mcpPrimaryResponse(value);
    const size = jsonResponseSize(envelope);
    expect(size.utf8Bytes).toBe(Buffer.byteLength(JSON.stringify(envelope), "utf8"));
    expect(size.estimatedTokens).toBe(Math.ceil(size.utf8Bytes / 3));
    expect(size.utf8Bytes).toBeGreaterThan(Buffer.byteLength(JSON.stringify(value, null, 2), "utf8") * 2);
    expect(JSON.parse(envelope.content[0]!.text)).toEqual(value);
    expect(envelope.structuredContent.result).toEqual(value);
  });
  it("splits only complete records and includes continuation metadata in the cap", () => {
    const items = Array.from({ length: 50 }, (_, id) => ({ id, text: '中文 " \\ '.repeat(50) }));
    const buildPage = (selected: readonly typeof items[number][]) => ({ items: selected, nextOffset: selected.length < items.length ? selected.length : null });
    const page = fitResponsePage({ items, buildPage, limits: { maxBytes: 6000, maxEstimatedTokens: 2000 } });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.length).toBeLessThan(items.length);
    expect(page.items).toEqual(items.slice(0, page.items.length));
    expect(page.nextOffset).toBe(page.items.length);
    expect(jsonResponseSize(mcpPrimaryResponse(page)).utf8Bytes).toBeLessThanOrEqual(6000);
  });
  it("reports an oversized first item instead of returning an empty looping page", () => {
    expect(() => fitResponsePage({
      items: ["中".repeat(5000)], buildPage: items => ({ items, nextOffset: items.length }),
      limits: { maxBytes: 4096, maxEstimatedTokens: 1024 },
    })).toThrowError(expect.objectContaining({ code: "POLICY_DENIED", details: expect.objectContaining({ maxBytes: 4096 }) }));
  });
  it("returns an empty exact page when there are no matches", () => {
    expect(fitResponsePage({ items: [], buildPage: items => ({ items, nextOffset: null }), limits: { maxBytes: 4096, maxEstimatedTokens: 1024 } }))
      .toEqual({ items: [], nextOffset: null });
  });
});
