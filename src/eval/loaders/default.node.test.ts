import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { defaultFileLoader } from "./default.node.js";

describe("node loader", () => {
    let root = "";

    before(async () => {
        root = await mkdtemp(join(tmpdir(), "bconf-loader-"));
        await mkdir(join(root, "a"));
        await writeFile(join(root, "a", "main.bconf"), "x = 1\n");
        await writeFile(join(root, "a", "sibling.bconf"), "y = 2\n");
        await writeFile(join(root, "top.bconf"), "z = 3\n");
    });

    after(async () => {
        await rm(root, { recursive: true, force: true });
    });

    test("resolves relative specifiers against the importing file's directory", async () => {
        const file = await defaultFileLoader("./sibling.bconf", join(root, "a", "main.bconf"));

        assert.equal(file.id, join(root, "a", "sibling.bconf"));
        assert.equal(file.source, "y = 2\n");
    });

    test("resolves parent directory specifiers", async () => {
        const file = await defaultFileLoader("../top.bconf", join(root, "a", "main.bconf"));

        assert.equal(file.id, join(root, "top.bconf"));
        assert.equal(file.source, "z = 3\n");
    });

    test("resolves against the working directory without an importing file", async () => {
        const file = await defaultFileLoader("./package.json");

        assert.equal(file.id, resolve(process.cwd(), "package.json"));
        assert.match(file.source, /"name": "bconfjs"/);
    });

    test("rejects missing files", async () => {
        await assert.rejects(defaultFileLoader("./missing.bconf", join(root, "top.bconf")), {
            code: "ENOENT",
        });
    });
});
