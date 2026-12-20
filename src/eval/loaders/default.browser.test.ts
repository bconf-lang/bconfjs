import { afterEach, describe, expect, test, vi } from "vitest";
import bconf from "bconfjs";
import { stubFetch } from "../../../test/helpers.ts";
import type { LoadedFile } from "../types.d.ts";

// default.browser.js reads browser globals, which only the browser tsconfig declares. It is loaded
// at runtime so the Node type-check never reaches it.
const { defaultFileLoader } = (await import(
    /* @vite-ignore */ new URL("./default.browser.js", import.meta.url).href
)) as {
    defaultFileLoader: (specifier: string, from?: string) => Promise<LoadedFile>;
};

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
        expect(file.source).toStrictEqual(new TextEncoder().encode("x = 1\n"));
    });

    test("reports non-success responses", async () => {
        stubFetch(() => new Response("nope", { status: 404 }));

        await expect(
            defaultFileLoader("./missing.bconf", "https://example.com/main.bconf"),
        ).rejects.toThrow(/status 404/);
    });

    test("an optional import ignores a 404 response", async () => {
        stubFetch(() => new Response("nope", { status: 404 }));
        const source = '...@import "https://example.com/missing.bconf" { optional }\nkept = true';

        await expect(bconf.parse(source)).resolves.toStrictEqual({ kept: true });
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

    test("uses the URL that a redirect led to as the id", async () => {
        stubFetch(() => {
            const response = new Response("");
            Object.defineProperty(response, "url", { value: "https://example.org/new.bconf" });
            return response;
        });

        const file = await defaultFileLoader("https://example.com/old.bconf");

        expect(file.id).toBe("https://example.org/new.bconf");
    });

    test("does not turn a file: specifier into a path on the server", async () => {
        const requested = stubFetch(() => new Response(""));

        await defaultFileLoader("file:///etc/app.bconf", "https://example.com/app/main.bconf");

        expect(requested).toStrictEqual(["file:///etc/app.bconf"]);
    });

    test("loads through the real default loader", async () => {
        const url = URL.createObjectURL(new Blob(["a = 1"]));

        await expect(bconf.load(url)).resolves.toStrictEqual({ a: 1 });
    });
});
