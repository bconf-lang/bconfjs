import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { LoadedFile } from "../types.d.ts";
import { defaultFileLoader } from "./default.node.js";

describe("node loader", () => {
    let root = "";

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "bconf-loader-"));
        await mkdir(join(root, "a"));
        await writeFile(join(root, "a", "main.bconf"), "x = 1\n");
        await writeFile(join(root, "a", "sibling.bconf"), "y = 2\n");
        await writeFile(join(root, "a", "with space.bconf"), "s = 1\n");
        await writeFile(join(root, "a", "bom.bconf"), "\uFEFFb = 1\n");
        await writeFile(join(root, "a", "double-bom.bconf"), "\uFEFF\uFEFFb = 1\n");
        await writeFile(join(root, "a", "invalid.bconf"), Buffer.from([0xff, 0xfe]));
        await writeFile(join(root, "top.bconf"), "z = 3\n");
    });

    afterAll(async () => {
        await rm(root, { recursive: true, force: true });
    });

    test("resolves relative specifiers against the importing file's directory", async () => {
        const file = await defaultFileLoader("./sibling.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "a", "sibling.bconf"));
        expect(file.source).toBe("y = 2\n");
    });

    test("resolves parent directory specifiers", async () => {
        const file = await defaultFileLoader("../top.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "top.bconf"));
        expect(file.source).toBe("z = 3\n");
    });

    test("resolves against the working directory without an importing file", async () => {
        const file = await defaultFileLoader("./package.json");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
        expect(file.source).toMatch(/"name": "bconfjs"/);
    });

    test("accepts file: URLs for the specifier and the importing file", async () => {
        const from = pathToFileURL(join(root, "a", "main.bconf")).href;
        const specifier = pathToFileURL(join(root, "a", "with space.bconf")).href;

        const file = await defaultFileLoader(specifier, from);

        expect(file.id).toBe(join(root, "a", "with space.bconf"));
        expect(file.source).toBe("s = 1\n");
    });

    test("resolves relative importing paths against the working directory", async () => {
        const file = await defaultFileLoader("../package.json", "conf/main.bconf");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
    });

    test("keeps a leading BOM for the lexer", async () => {
        const single = await defaultFileLoader(join(root, "a", "bom.bconf"));
        const double = await defaultFileLoader(join(root, "a", "double-bom.bconf"));

        expect(single.source).toBe("\uFEFFb = 1\n");
        expect(double.source).toBe("\uFEFF\uFEFFb = 1\n");
    });

    test("rejects files that are not valid UTF-8", async () => {
        await expect(defaultFileLoader(join(root, "a", "invalid.bconf"))).rejects.toThrow(
            TypeError,
        );
    });

    test("rejects missing files", async () => {
        await expect(
            defaultFileLoader("./missing.bconf", join(root, "top.bconf")),
        ).rejects.toMatchObject({
            code: "ENOENT",
        });
    });
});

/**
 * @param {(url: string) => Response} handler
 * @returns {string[]}
 */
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

// The browser loader reads globals that only exist in a browser. Its location handling runs in
// Node because `location` cannot be replaced in a browser window.
describe("browser loader location handling", () => {
    let loader: {
        defaultFileLoader: (specifier: string, from?: string) => Promise<LoadedFile>;
    };

    beforeAll(async () => {
        loader = (await import(
            /* @vite-ignore */ new URL("./default.browser.js", import.meta.url).href
        )) as {
            defaultFileLoader: (specifier: string, from?: string) => Promise<LoadedFile>;
        };
    });

    afterEach(() => {
        Reflect.deleteProperty(globalThis, "location");
        vi.unstubAllGlobals();
    });

    test("resolves relative specifiers against a worker-like location", async () => {
        Object.defineProperty(globalThis, "location", {
            value: { href: "https://worker.example/jobs/worker.js" },
            configurable: true,
        });
        const requested = stubFetch(() => new Response(""));

        await loader.defaultFileLoader("./b.bconf");

        expect(requested).toStrictEqual(["https://worker.example/jobs/b.bconf"]);
    });

    test("resolves absolute URLs without a location", async () => {
        const requested = stubFetch(() => new Response(""));

        const file = await loader.defaultFileLoader("https://example.com/app.bconf");

        expect(requested).toStrictEqual(["https://example.com/app.bconf"]);
        expect(file.id).toBe("https://example.com/app.bconf");
        await expect(loader.defaultFileLoader("./b.bconf")).rejects.toThrow(/Invalid URL/);
    });
});
