import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { LoadedFile } from "../../types/evaluation.js";

// default.browser.js reads `window`, which only the browser tsconfig declares. It is loaded at
// runtime so the Node type-check never reaches it.
const { defaultFileLoader } = (await import(
    new URL("./default.browser.js", import.meta.url).href
)) as {
    defaultFileLoader: (specifier: string, from?: string) => Promise<LoadedFile>;
};

function stubFetch(handler: (url: string) => Response): string[] {
    const requested: string[] = [];
    globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
        const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requested.push(url);
        return handler(url);
    };
    return requested;
}

describe("browser loader", () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    test("resolves relative specifiers against the importing URL", async () => {
        const requested = stubFetch(() => new Response("x = 1\n"));

        const file = await defaultFileLoader("./b.bconf", "https://example.com/app/main.bconf");

        assert.deepEqual(requested, ["https://example.com/app/b.bconf"]);
        assert.equal(file.id, "https://example.com/app/b.bconf");
        assert.equal(file.source, "x = 1\n");
    });

    test("reports non-success responses", async () => {
        stubFetch(() => new Response("nope", { status: 404 }));

        await assert.rejects(
            defaultFileLoader("./missing.bconf", "https://example.com/main.bconf"),
            /status 404/,
        );
    });

    test("requires a base URL when there is no importing file", async () => {
        stubFetch(() => new Response(""));

        await assert.rejects(defaultFileLoader("./main.bconf"), /without a base URL/);
    });
});
