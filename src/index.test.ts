import { describe, expect, test } from "vitest";
import bconf, { type ResolvedValue } from "bconfjs";
import type { DocumentNode } from "./ast/index.d.ts";

describe("default export", () => {
    test("parse returns a document", () => {
        const document: DocumentNode = bconf.parse("a = 1");
        expect(document.type).toBe("doc");
        expect(document.body.length).toBe(1);
    });

    test("evaluate returns a plain value", async () => {
        const value: ResolvedValue = await bconf.evaluate(bconf.parse("a = 1"));
        expect(value).toStrictEqual({ a: 1 });
    });

    test("load returns a plain value", async () => {
        const value: ResolvedValue = await bconf.load("entry.bconf", {
            loadFile: () => ({ id: "entry.bconf", source: "a = 1" }),
        });
        expect(value).toStrictEqual({ a: 1 });
    });
});
