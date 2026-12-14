import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import bconf from "bconfjs";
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
        await writeFile(join(root, "top.bconf"), "z = 3\n");
    });

    afterAll(async () => {
        await rm(root, { recursive: true, force: true });
    });

    test("resolves relative specifiers against the importing file's directory", async () => {
        const file = await defaultFileLoader("./sibling.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "a", "sibling.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("y = 2\n"));
    });

    test("resolves parent directory specifiers", async () => {
        const file = await defaultFileLoader("../top.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "top.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("z = 3\n"));
    });

    test("resolves against the working directory without an importing file", async () => {
        const file = await defaultFileLoader("./package.json");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
        expect(String(file.source)).toMatch(/"name": "bconfjs"/);
    });

    test("accepts file: URLs for the specifier and the importing file", async () => {
        const from = pathToFileURL(join(root, "a", "main.bconf")).href;
        const specifier = pathToFileURL(join(root, "a", "with space.bconf")).href;

        const file = await defaultFileLoader(specifier, from);

        expect(file.id).toBe(join(root, "a", "with space.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("s = 1\n"));
    });

    test("resolves relative importing paths against the working directory", async () => {
        const file = await defaultFileLoader("../package.json", "conf/main.bconf");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
    });

    test("rejects missing files", async () => {
        await expect(
            defaultFileLoader("./missing.bconf", join(root, "top.bconf")),
        ).rejects.toMatchObject({
            code: "ENOENT",
        });
    });
});

describe("remote files", () => {
    const files: Record<string, string> = {
        "/config/main.bconf": '@import "./shared/base.bconf"\n@import "/root.bconf"',
        "/config/shared/base.bconf": '@import "../colors.bconf"\nbase = true',
        "/config/colors.bconf": 'color = "red"',
        "/root.bconf": "root = true",
        "/loop.bconf": '@import "/old-loop.bconf"',
        "/local.bconf": `@import ${JSON.stringify(import.meta.url)}`,
    };
    const redirects: Record<string, string> = {
        "/old/main.bconf": "/config/main.bconf",
        "/old-loop.bconf": "/loop.bconf",
    };
    const server = createServer((request, response) => {
        const path = request.url ?? "";
        const target = redirects[path];
        const source = files[path];

        if (target !== undefined) {
            response.writeHead(302, { location: target }).end();
        } else {
            // The body of an error must never be read as a config.
            response.writeHead(source === undefined ? 404 : 200).end(source ?? "body = 1");
        }
    });
    let origin = "";

    beforeAll(async () => {
        await new Promise<void>((done) => {
            server.listen(0, "127.0.0.1", done);
        });
        const address = server.address();
        origin = `http://127.0.0.1:${typeof address === "object" ? address?.port : ""}`;
    });

    afterAll(() => {
        server.close();
    });

    test("a local document imports a remote file, which imports others", async () => {
        const source = `@import "${origin}/config/main.bconf"`;

        await expect(bconf.parse(source)).resolves.toStrictEqual({
            color: "red",
            base: true,
            root: true,
        });
    });

    test("loads a URL directly", async () => {
        const url = new URL("/root.bconf", origin);

        await expect(bconf.load(url)).resolves.toStrictEqual({ root: true });
        await expect(defaultFileLoader("./root.bconf", `${origin}/main.bconf`)).resolves.toEqual({
            id: url.href,
            source: new TextEncoder().encode("root = true"),
        });
    });

    test("imports resolve from the URL a redirect led to", async () => {
        await expect(bconf.load(`${origin}/old/main.bconf`)).resolves.toStrictEqual({
            color: "red",
            base: true,
            root: true,
        });
    });

    test("detects a file that imports itself through a redirect", async () => {
        await expect(bconf.load(`${origin}/loop.bconf`)).rejects.toMatchObject({
            code: "eval.circular-file",
        });
    });

    test("rejects error responses", async () => {
        await expect(bconf.load(`${origin}/missing.bconf`)).rejects.toThrow(/status 404/);
    });

    test("a remote file cannot read from disk", async () => {
        await expect(bconf.load(`${origin}/local.bconf`)).rejects.toMatchObject({
            code: "eval.invalid-import",
        });
        await expect(defaultFileLoader(import.meta.url, `${origin}/main.bconf`)).rejects.toThrow(
            /fetch failed/,
        );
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
