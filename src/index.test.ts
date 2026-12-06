import assert from "node:assert/strict";
import { describe, test } from "node:test";
import bconf, { type ResolvedValue } from "bconfjs";
import type { DocumentNode } from "./ast/nodes.d.ts";

describe("default export", () => {
    test("parse returns a document", () => {
        const document: DocumentNode = bconf.parse("a = 1");
        assert.equal(document.type, "doc");
        assert.equal(document.body.length, 1);
    });

    test("evaluate returns a plain value", async () => {
        const value: ResolvedValue = await bconf.evaluate(bconf.parse("a = 1"));
        assert.deepEqual(value, { a: 1 });
    });

    test("load returns a plain value", async () => {
        const value: ResolvedValue = await bconf.load("entry.bconf", {
            loadFile: () => ({ id: "entry.bconf", source: "a = 1" }),
        });
        assert.deepEqual(value, { a: 1 });
    });
});
