import { describe, expect, test, vi } from "vitest";
import { BconfError } from "../index.js";
import { evalSource, getRejection, rejectSource } from "../../test/helpers.ts";
import type { EvaluatorOpts, FileLoader, LoadedFile } from "./types.d.ts";

// Resolves specifiers against the importing file, like the loaders in this package.
function makeResolvingLoader(files: Record<string, string>): FileLoader {
    return (specifier, from) => {
        const id = from === undefined ? specifier : new URL(specifier, `file://${from}`).pathname;
        const source = files[id];

        if (source === undefined) {
            throw new Error(`Missing test file ${id}`);
        }

        return { id, source };
    };
}

// One value, and two exported variables.
const withConfig: EvaluatorOpts = {
    filename: "/main.bconf",
    loadFile: makeResolvingLoader({
        "/config.bconf": '$host = "h"\n$port = 1\ntimeout = 30\n@export { $host; $port }',
    }),
};

describe("Built-in directives", () => {
    describe("@import", () => {
        describe("Merging values", () => {
            test("hides variables declared inside an imported block", async () => {
                const files = { "/base.bconf": `cfg = { $secret = 1; a = 2 }` };

                await rejectSource(
                    '$c = @import "./base.bconf"\nvalue = $c.cfg.$secret',
                    /Undefined variable/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });
        });

        describe("Options", () => {
            test("warns when an optional file cannot be loaded and there is a logger", async () => {
                const warn = vi.fn();
                const opts: EvaluatorOpts = {
                    filename: "main.bconf",
                    loadFile: makeResolvingLoader({ "/config.bconf": "a = 1" }),
                    logger: { warn },
                };

                expect(
                    await evalSource('...@import "./missing.bconf" { optional }\nresult = 1', opts),
                ).toStrictEqual({ result: 1 });
                expect(warn).toHaveBeenCalledTimes(1);
                expect(warn).toHaveBeenCalledWith(
                    "Optional file `./missing.bconf` could not be loaded at main.bconf:1:4",
                );
            });

            test("rejects unknown option keys without loading the file", async () => {
                let calls = 0;
                const error = await getRejection(
                    evalSource('...@import "./missing.bconf" { other = true }', {
                        filename: "/main.bconf",
                        loadFile: () => {
                            calls += 1;
                            return { id: "/missing.bconf", source: "" };
                        },
                    }),
                );

                expect(error.code).toBe("eval.invalid-argument");
                expect(error.reason).toBe(
                    "@import: only the option `optional` is valid but found `other`",
                );
                expect(calls).toBe(0);
            });

            test("rejects an optional value that is not a boolean", async () => {
                const error = await getRejection(
                    evalSource('@import "./config.bconf" { optional = "yes" }', withConfig),
                );

                expect(error.code).toBe("eval.invalid-argument");
                expect(error.reason).toBe(
                    "@import: option `optional` must be a boolean but found a string",
                );
            });

            test("reports a BconfError from the loader at the import, even when optional", async () => {
                const denied = new BconfError("eval.custom", "Files are not allowed");
                const error = await getRejection(
                    evalSource('...@import "./blocked.bconf" { optional }', {
                        filename: "/main.bconf",
                        loadFile: () => {
                            throw denied;
                        },
                    }),
                );

                expect(error.code).toBe("eval.custom");
                expect(error.message).toBe("Files are not allowed at /main.bconf:1:4");
                expect(error.cause).toBe(denied);
            });

            test.each([
                [
                    "no file loader",
                    '...@import "./a.bconf" { optional }',
                    {},
                    "eval.no-file-loader",
                ],
                [
                    "an import nested too deeply",
                    '...@import "./a.bconf" { optional }',
                    { maxImportDepth: 0, loadFile: makeResolvingLoader({ "/a.bconf": "" }) },
                    "eval.too-deep",
                ],
                [
                    "invalid UTF-8",
                    '...@import "./bytes.bconf" { optional }',
                    {
                        loadFile: (): LoadedFile => ({
                            id: "/bytes.bconf",
                            source: new Uint8Array([0xff]),
                        }),
                    },
                    "syntax.unexpected",
                ],
            ])("still fails with %s when optional", async (_case, source, opts, code) => {
                const error = await getRejection(
                    evalSource(source, { filename: "/main.bconf", ...opts }),
                );

                expect(error.code).toBe(code);
            });
        });

        describe("Paths and loading", () => {
            test("takes options from any expression that resolves to a block", async () => {
                const source = `
                    $s = { nested = { optional = true } }
                    $none = null
                    a = @import "./missing.bconf" $s.nested
                    b = @import "./missing.bconf" coalesce($none, { optional = true })
                `;

                expect(await evalSource(source, withConfig)).toStrictEqual({ a: {}, b: {} });
            });

            test.each([
                ["@import foo", "@import argument 1 must be a string path but found word `foo`"],
                [
                    '$s = "x"\n@import "./config.bconf" $s',
                    "@import argument 2 must be a block but found a string",
                ],
            ])("reports the type mismatch in %j", async (source, reason) => {
                const error = await getRejection(evalSource(source, withConfig));

                expect(error.code).toBe("eval.type-mismatch");
                expect(error.reason).toBe(reason);
            });

            test.each([
                [
                    "//host/x",
                    "Cannot import `//host/x`: only paths and file:, http: and https: URLs can be imported",
                ],
                [
                    "\\\\server\\share",
                    "Cannot import `\\\\\\\\server\\\\share`: only paths and file:, http: and https: URLs can be imported",
                ],
                [
                    "file://host/x",
                    "Cannot import `file://host/x`: only paths and file:, http: and https: URLs can be imported",
                ],
            ])("rejects unsupported @import specifier %j", async (specifier, reason) => {
                const calls: string[] = [];
                const error = await getRejection(
                    evalSource(`@import ${JSON.stringify(specifier)}`, {
                        filename: "/main.bconf",
                        loadFile: (path) => {
                            calls.push(path);
                            return { id: path, source: "a = 1" };
                        },
                    }),
                );

                expect(error.code).toBe("eval.invalid-import");
                expect(error.reason).toBe(reason);
                expect(calls).toStrictEqual([]);
            });

            test.each([
                "./a.bconf",
                "a.bconf",
                "/etc/a.bconf",
                "C:\\a.bconf",
                "C:/a.bconf",
                "file:///etc/a.bconf",
                "./a:b.bconf",
            ])("loads supported @import specifier %j", async (specifier) => {
                const calls: string[] = [];
                const value = await evalSource(`...@import ${JSON.stringify(specifier)}`, {
                    filename: "/main.bconf",
                    loadFile: (path) => {
                        calls.push(path);
                        return { id: path, source: "a = 1" };
                    },
                });

                expect(value).toStrictEqual({ a: 1 });
                expect(calls).toStrictEqual([specifier]);
            });

            test.each([
                [
                    "/app/main.bconf",
                    "https://example.com/app.bconf",
                    "https://example.com/app.bconf",
                ],
                [
                    "/app/main.bconf",
                    " HTTP://Example.com/a b.bconf",
                    "http://example.com/a%20b.bconf",
                ],
                [undefined, "https://example.com/app.bconf", "https://example.com/app.bconf"],
                [
                    "https://example.com/config/main.bconf",
                    "./b.bconf",
                    "https://example.com/config/b.bconf",
                ],
                [
                    "https://example.com/main.bconf",
                    "//example.org/b.bconf",
                    "https://example.org/b.bconf",
                ],
            ])("in %s, @import %j loads %s", async (filename, path, expected) => {
                const calls: [string, string | undefined][] = [];

                const value = await evalSource(`...@import ${JSON.stringify(path)}`, {
                    ...(filename === undefined ? {} : { filename }),
                    loadFile: (specifier, from) => {
                        calls.push([specifier, from]);
                        return { id: specifier, source: "a = 1" };
                    },
                });

                expect(value).toStrictEqual({ a: 1 });
                expect(calls).toStrictEqual([[expected, filename]]);
            });

            test.each([
                [
                    " FILE:/etc/a.bconf",
                    "Cannot import ` FILE:/etc/a.bconf`: a remote file cannot import local files",
                ],
                [
                    "C:/a.bconf",
                    "Cannot import `C:/a.bconf`: a remote file cannot import local files",
                ],
            ])("a remote file cannot import %j", async (path, reason) => {
                const calls: string[] = [];

                const error = await getRejection(
                    evalSource('@import "https://example.com/main.bconf"', {
                        filename: "/main.bconf",
                        loadFile: (specifier) => {
                            calls.push(specifier);
                            return { id: specifier, source: `@import ${JSON.stringify(path)}` };
                        },
                    }),
                );

                expect(error.code).toBe("eval.invalid-import");
                expect(error.reason).toBe(reason);
                expect(error.filename).toBe("https://example.com/main.bconf");
                expect(calls).toStrictEqual(["https://example.com/main.bconf"]);
            });
        });
    });

    describe("@bconf", () => {
        test.each(["0.7", "0.7.0"])("accepts the supported version %s", async (version) => {
            expect(
                await evalSource(`@bconf { version = ${JSON.stringify(version)} }\na = 1`),
            ).toStrictEqual({ a: 1 });
        });

        test("accepts an empty options block", async () => {
            expect(await evalSource("@bconf {}\na = 1")).toStrictEqual({ a: 1 });
        });

        test("rejects an unsupported version", async () => {
            const error = await getRejection(evalSource('@bconf { version = "0.07" }'));

            expect(error.code).toBe("eval.unsupported-version");
            expect(error.reason).toBe(
                "Unsupported bconf version `0.07`: supported versions are `0.7`, `0.7.0`, `0.7.1`",
            );
        });
    });

    describe("@export", () => {
        test("a standalone variable never refers to one declared in the export block", async () => {
            await rejectSource("@export { $a = 1; $a }", /Undefined variable/);

            const files = { "/config.bconf": `$a = 5\n@export { $a = 1; $a }` };

            expect(
                await evalSource(`$config = @import "./config.bconf"\nvalue = $config.$a`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: 5 });
        });

        test("rejects a standalone variable with a path", async () => {
            const error = await getRejection(evalSource("@export { $cfg.host }"));

            expect(error.code).toBe("eval.invalid-argument");
        });

        test("rejects a directive in the export block", async () => {
            const error = await getRejection(evalSource('@export { @import "./other.bconf" }'));

            expect(error.code).toBe("eval.invalid-argument");
        });

        test.each([
            ['$missing; $b = ref("nope")', "eval.undefined-variable"],
            ['$a = ref("nope"); 5', "eval.undefined-key"],
        ])("reports the first invalid item of %s", async (items, code) => {
            const error = await getRejection(evalSource(`@export { ${items} }`));

            expect(error.code).toBe(code);
        });

        test("locates invalid items at the item", async () => {
            const simple = await getRejection(evalSource("@export { key = 1 }"));
            expect(simple.code).toBe("eval.invalid-argument");
            expect(simple.loc?.offset).toBe(10);
        });

        test("rejects a variable as the @export argument", async () => {
            const error = await getRejection(evalSource("$v = { $a = 1 }\n@export $v"));

            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe("@export argument 1 must be a block but found a variable");
        });
    });
});
