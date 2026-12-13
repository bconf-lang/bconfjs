import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { defaultFileLoader } from "./default.node.js";

describe("node loader", () => {
    let root = "";

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "bconf-loader-"));
        await mkdir(join(root, "a"));
        await writeFile(join(root, "a", "main.bconf"), "x = 1\n");
        await writeFile(join(root, "a", "sibling.bconf"), "y = 2\n");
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

    test("rejects missing files", async () => {
        await expect(
            defaultFileLoader("./missing.bconf", join(root, "top.bconf")),
        ).rejects.toMatchObject({
            code: "ENOENT",
        });
    });
});
