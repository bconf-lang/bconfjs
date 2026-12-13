import { afterEach, describe, expect, test, vi } from "vitest";
import bconf from "bconfjs";
import type { LoadedFile } from "../types.d.ts";

// default.browser.js reads browser globals, which only the browser tsconfig declares. It is loaded
// at runtime so the Node type-check never reaches it.
const { defaultFileLoader } = (await import(
    /* @vite-ignore */ new URL("./default.browser.js", import.meta.url).href
)) as {
    defaultFileLoader: (specifier: string, from?: string) => Promise<LoadedFile>;
};

function stubFetch(handler: (url: string) => Response): string[] {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request): Promise<Response> => {
        const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requested.push(url);
        return handler(url);
    });
    return requested;
}

function pageUrl(): string {
    return (globalThis as unknown as { location: { href: string } }).location.href;
}

describe("browser loader", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test("resolves relative specifiers against the importing URL", async () => {
        const requested = stubFetch(() => new Response("x = 1\n"));

        const file = await defaultFileLoader("./b.bconf", "https://example.com/app/main.bconf");

        expect(requested).toStrictEqual(["https://example.com/app/b.bconf"]);
        expect(file.id).toBe("https://example.com/app/b.bconf");
        expect(file.source).toBe("x = 1\n");
    });

    test("reports non-success responses", async () => {
        stubFetch(() => new Response("nope", { status: 404 }));

        await expect(
            defaultFileLoader("./missing.bconf", "https://example.com/main.bconf"),
        ).rejects.toThrow(/status 404/);
    });

    test("resolves relative specifiers against the page URL", async () => {
        const requested = stubFetch(() => new Response(""));

        await defaultFileLoader("./main.bconf");

        expect(requested).toStrictEqual([new URL("./main.bconf", pageUrl()).href]);
    });

    test("resolves relative importing URLs against the page URL", async () => {
        const requested = stubFetch(() => new Response(""));

        await defaultFileLoader("./b.bconf", "main.bconf");

        const base = new URL("main.bconf", pageUrl());
        expect(requested).toStrictEqual([new URL("./b.bconf", base).href]);
    });

    test("treats a file: specifier as its path", async () => {
        const requested = stubFetch(() => new Response(""));

        await defaultFileLoader("file:///etc/app.bconf", "https://example.com/app/main.bconf");

        expect(requested).toStrictEqual(["https://example.com/etc/app.bconf"]);
    });

    test("decodes UTF-8 strictly and keeps a leading BOM", async () => {
        stubFetch(
            () => new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x20, 0x3d, 0x20, 0x31])),
        );

        const file = await defaultFileLoader("https://example.com/a.bconf");
        expect(file.source).toBe("\uFEFFa = 1");

        stubFetch(() => new Response(new Uint8Array([0xff, 0xfe])));
        await expect(defaultFileLoader("https://example.com/b.bconf")).rejects.toThrow(TypeError);
    });

    test("loads through the real default loader", async () => {
        const url = URL.createObjectURL(new Blob(["a = 1"]));

        await expect(bconf.load(url)).resolves.toStrictEqual({ a: 1 });
    });
});
