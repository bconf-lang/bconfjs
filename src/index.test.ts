import { describe, expect, test } from "vitest";
import bconf, { type ResolvedValue } from "bconfjs";

describe("default export", () => {
    test("parse returns a plain value", async () => {
        const value: ResolvedValue = await bconf.parse('a = env("NAME")', { env: { NAME: "x" } });
        expect(value).toStrictEqual({ a: "x" });
    });

    test("parse rejects syntax and evaluation errors", async () => {
        const opts = { filename: "main.bconf" };

        await expect(bconf.parse("a = ]", opts)).rejects.toMatchObject({
            code: "syntax.unexpected",
            filename: "main.bconf",
        });
        await expect(bconf.parse("a = $b", opts)).rejects.toMatchObject({
            code: "eval.undefined-variable",
            filename: "main.bconf",
        });
    });

    test("load returns a plain value", async () => {
        const value: ResolvedValue = await bconf.load("entry.bconf", {
            loadFile: () => ({ id: "entry.bconf", source: "a = 1" }),
        });
        expect(value).toStrictEqual({ a: 1 });
    });

    test("parse resolves imports from a URL filename", async () => {
        const filename = new URL("file:///etc/main.bconf");
        const calls: [string, string | undefined][] = [];

        const value = await bconf.parse('...@import "./base.bconf"', {
            filename,
            loadFile: (specifier, from) => {
                calls.push([specifier, from]);
                return { id: "base", source: "a = 1" };
            },
        });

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
