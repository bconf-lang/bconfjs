import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import bconf from "bconfjs";
import { loadUrl } from "bconfjs/browser";
import { loadFile, loadFileOrUrl } from "bconfjs/node";
import { stubFetch } from "../../test/helpers.ts";

describe("loadFile", () => {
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
        const file = await loadFile("./sibling.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "a", "sibling.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("y = 2\n"));
    });

    test("resolves parent directory specifiers", async () => {
        const file = await loadFile("../top.bconf", join(root, "a", "main.bconf"));

        expect(file.id).toBe(join(root, "top.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("z = 3\n"));
    });

    test("resolves against the working directory without an importing file", async () => {
        const file = await loadFile("./package.json");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
        expect(String(file.source)).toMatch(/"name": "bconfjs"/);
    });

    test("accepts file: URLs for the specifier and the importing file", async () => {
        const from = pathToFileURL(join(root, "a", "main.bconf")).href;
        const specifier = pathToFileURL(join(root, "a", "with space.bconf")).href;

        const file = await loadFile(specifier, from);

        expect(file.id).toBe(join(root, "a", "with space.bconf"));
        expect(file.source).toStrictEqual(Buffer.from("s = 1\n"));
    });

    test("resolves relative importing paths against the working directory", async () => {
        const file = await loadFile("../package.json", "conf/main.bconf");

        expect(file.id).toBe(resolve(process.cwd(), "package.json"));
    });

    test("rejects missing files", async () => {
        await expect(loadFile("./missing.bconf", join(root, "top.bconf"))).rejects.toMatchObject({
            code: "ENOENT",
        });
    });

    test("never fetches, even for an optional import", async () => {
        const requested = stubFetch(() => new Response("a = 1"));
        const url = "https://example.com/a.bconf";
        const denied = {
            code: "eval.invalid-import",
            reason: `Cannot load \`${url}\`: remote files are not allowed`,
        };

        await expect(bconf.load(url, { loadFile })).rejects.toMatchObject(denied);
        await expect(
            bconf.parse(`\n...@import "${url}" { optional }`, { loadFile }),
        ).rejects.toMatchObject({ ...denied, loc: { row: 2, col: 4 } });
        await expect(loadFile("./a.bconf", "https://example.com/main.bconf")).rejects.toMatchObject(
            { code: "eval.invalid-import" },
        );
        expect(requested).toStrictEqual([]);
        vi.unstubAllGlobals();
    });
});

describe("loadFileOrUrl", () => {
    const files: Record<string, string> = {
        "/config/main.bconf": '...@import "./shared/base.bconf"\n...@import "/root.bconf"',
        "/config/shared/base.bconf": '...@import "../colors.bconf"\nbase = true',
        "/config/colors.bconf": 'color = "red"',
        "/root.bconf": "root = true",
        "/loop.bconf": '...@import "/old-loop.bconf"',
        "/local.bconf": `...@import ${JSON.stringify(import.meta.url)}`,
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
        const source = `...@import "${origin}/config/main.bconf"`;

        await expect(bconf.parse(source, { loadFile: loadFileOrUrl })).resolves.toStrictEqual({
            color: "red",
            base: true,
            root: true,
        });
    });

    test("loads a URL directly", async () => {
        const url = new URL("/root.bconf", origin);

        await expect(bconf.load(url, { loadFile: loadFileOrUrl })).resolves.toStrictEqual({
            root: true,
        });
        await expect(loadFileOrUrl("./root.bconf", `${origin}/main.bconf`)).resolves.toEqual({
            id: url.href,
            source: new TextEncoder().encode("root = true"),
        });
    });

    test("imports resolve from the URL a redirect led to", async () => {
        await expect(
            bconf.load(`${origin}/old/main.bconf`, { loadFile: loadFileOrUrl }),
        ).resolves.toStrictEqual({
            color: "red",
            base: true,
            root: true,
        });
    });

    test("detects a file that imports itself through a redirect", async () => {
        await expect(
            bconf.load(`${origin}/loop.bconf`, { loadFile: loadFileOrUrl }),
        ).rejects.toMatchObject({
            code: "eval.circular-file",
        });
    });

    test("rejects error responses", async () => {
        await expect(
            bconf.load(`${origin}/missing.bconf`, { loadFile: loadFileOrUrl }),
        ).rejects.toThrow(/status 404/);
    });

    test("an optional import ignores a 404 response", async () => {
        const source = `...@import "${origin}/missing.bconf" { optional }\nkept = true`;

        await expect(bconf.parse(source, { loadFile: loadFileOrUrl })).resolves.toStrictEqual({
            kept: true,
        });
    });

    test("a remote file cannot read from disk", async () => {
        await expect(
            bconf.load(`${origin}/local.bconf`, { loadFile: loadFileOrUrl }),
        ).rejects.toMatchObject({
            code: "eval.invalid-import",
        });
        await expect(loadFileOrUrl(import.meta.url, `${origin}/main.bconf`)).rejects.toThrow(
            /fetch failed/,
        );
    });
});

// These run in Node because `location` cannot be replaced in a browser window.
describe("loadUrl", () => {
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

        await loadUrl("./b.bconf");

        expect(requested).toStrictEqual(["https://worker.example/jobs/b.bconf"]);
    });

    test("resolves absolute URLs without a location", async () => {
        const requested = stubFetch(() => new Response(""));

        const file = await loadUrl("https://example.com/app.bconf");

        expect(requested).toStrictEqual(["https://example.com/app.bconf"]);
        expect(file.id).toBe("https://example.com/app.bconf");
        await expect(loadUrl("./b.bconf")).rejects.toThrow(/Invalid URL/);
    });
});
