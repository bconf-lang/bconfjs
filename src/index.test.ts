import { describe, expect, test } from "vitest";
import bconf, { type ResolvedValue } from "bconfjs";
import type { DocumentNode } from "./parser/ast.d.ts";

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

    test("parse remembers a URL filename for evaluate", async () => {
        const filename = new URL("file:///etc/main.bconf");
        const document = bconf.parse('@import "./base.bconf"', { filename });
        const calls: [string, string | undefined][] = [];

        const value = await bconf.evaluate(document, {
            loadFile: (specifier, from) => {
                calls.push([specifier, from]);
                return { id: "base", source: "a = 1" };
            },
        });

        expect(document.filename).toBe(filename.href);
        expect(calls).toStrictEqual([["./base.bconf", filename.href]]);
        expect(value).toStrictEqual({ a: 1 });
    });

    test("load accepts a URL", async () => {
        const url = new URL("file:///etc/main.bconf");
        const calls: [string, string | undefined][] = [];

        const value = await bconf.load(url, {
            loadFile: (specifier, from) => {
                calls.push([specifier, from]);
                return { id: "entry", source: "a = 1" };
            },
        });

        expect(calls).toStrictEqual([[url.href, undefined]]);
        expect(value).toStrictEqual({ a: 1 });
    });
});
