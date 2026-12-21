import { describe, expect, test, vi } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { evalSource, getRejection, rejectSource } from "../../test/helpers.ts";
import type { EvaluatorOpts, FileLoader, LoadedFile } from "./types.d.ts";
import type { Expression } from "../parser/ast.d.ts";

// Resolves specifiers against the importing file, like the default loader.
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
            test("evaluates @import in isolation before merging", async () => {
                const files = {
                    "/base.bconf": `
                            $env = "prod"
                            host = (eq($env, "prod") => "example.com" | "localhost")
                            port = 8080
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $env = "dev"
                                ...@import "./base.bconf"
                                port = 9000
                                root_env = $env
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "example.com", port: 9000, root_env: "dev" });
            });

            test("keeps imported values limited to resolved key-values", async () => {
                const files = {
                    "/base.bconf": `
                            $secret = 1
                            nested = { $inner = 2; value = 3 }
                            host = "example.com"
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $x = @import "./base.bconf"
                                result = $x
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ result: { nested: { value: 3 }, host: "example.com" } });

                await rejectSource(
                    `
                            $x = @import "./base.bconf"
                            leak = $x.$secret
                        `,
                    /Undefined variable/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );

                await rejectSource(
                    `
                            $x = @import "./base.bconf"
                            leak = $x.nested.$inner
                        `,
                    /Undefined variable/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });

            test("hides variables declared inside an imported block", async () => {
                const files = { "/base.bconf": `cfg = { $secret = 1; a = 2 }` };

                expect(
                    await evalSource('$c = @import "./base.bconf"\nvalue = $c.cfg.a', {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader(files),
                    }),
                ).toStrictEqual({ value: 2 });

                await rejectSource(
                    '$c = @import "./base.bconf"\nvalue = $c.cfg.$secret',
                    /Undefined variable/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });

            test("inserts @import output into the current block", async () => {
                const files = {
                    "/base.bconf": `host = "example.com"`,
                };

                expect(
                    await evalSource(
                        `
                                wrap = {
                                    ...@import "./base.bconf"
                                    local = 1
                                }
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ wrap: { host: "example.com", local: 1 } });
            });

            test("copies an imported container before writing into it", async () => {
                const files = {
                    "/base.bconf": `nested = { value = 1; list = [1, 2] }\nlist = [1, 2]`,
                    "/mutator.bconf": `
                            $copy = @import "./base.bconf"
                            $copy.nested.value = 10
                            $copy.list[0] = 10
                            $copy.nested.list = [1, 2, 3]
                            ...$copy
                            nested.value = 20
                            list[1] = 20
                            nested.list = [1, 2, 3, 4]
                        `,
                    "/reader.bconf": `...@import "./base.bconf"`,
                };
                const base = { nested: { value: 1, list: [1, 2] }, list: [1, 2] };

                expect(
                    await evalSource(
                        `
                                mutated = @import "./mutator.bconf"
                                original = @import "./reader.bconf"
                                later = @import "./base.bconf"
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({
                    mutated: { nested: { value: 20, list: [1, 2, 3, 4] }, list: [10, 20] },
                    original: base,
                    later: base,
                });
            });

            test("gives custom directives their own copy of imported values", async () => {
                const files = { "/base.bconf": "nested = { list = [1] }" };

                expect(
                    await evalSource(
                        `
                                @clear { copy = @import "./base.bconf" }
                                original = @import "./base.bconf"
                            `,
                        {
                            filename: "/main.bconf",
                            loadFile: makeResolvingLoader(files),
                            directives: {
                                clear: async (args, ctx): Promise<undefined> => {
                                    const empty = (node: unknown): void => {
                                        if (typeof node !== "object" || node === null) {
                                            return;
                                        }
                                        Object.values(node).forEach(empty);
                                        if (Array.isArray(node)) {
                                            node.length = 0;
                                        }
                                    };
                                    empty(await ctx.evaluate(args[0] as Expression));
                                },
                            },
                        },
                    ),
                ).toStrictEqual({ original: { nested: { list: [1] } } });
            });

            test("copies an exported block before writing into it", async () => {
                const files = {
                    "/config.bconf": `
                            $exported = { shown = 2 }
                            @export { $exported }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $config = @import "./config.bconf"
                                before = $config.$exported.shown
                                $config.$exported.shown = 3
                                changed = $config.$exported.shown
                                $fresh = @import "./config.bconf"
                                fresh = $fresh.$exported.shown
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ before: 2, changed: 3, fresh: 2 });
            });

            test("imports exported variables", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            $port = 8080
                            @export { $host; $port }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $config = @import "./config.bconf"
                                server.host = $config.$host
                                server.port = $config.$port
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ server: { host: "localhost", port: 8080 } });
            });

            test("writes through and declares imported variable keys", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            $port = 8080
                            @export { $host; $port }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $cfg = @import "./config.bconf"
                                $cfg.$host = "example.com"
                                $cfg.$new = 1
                                $cfg.$fallback ?= 2
                                host = $cfg.$host
                                port = $cfg.$port
                                new = $cfg.$new
                                fallback = $cfg.$fallback
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({
                    host: "example.com",
                    port: 8080,
                    new: 1,
                    fallback: 2,
                });

                await rejectSource(
                    `
                            $cfg = @import "./config.bconf"
                            value = $cfg.$new
                        `,
                    /Undefined variable `\$new`/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });
        });

        describe("Options", () => {
            test("returns an empty block when an optional file cannot be loaded", async () => {
                const opts: EvaluatorOpts = {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader({ "/config.bconf": "a = 1" }),
                };

                expect(
                    await evalSource(
                        `
                                ...@import "./missing.bconf" { optional }
                                result = 1
                            `,
                        opts,
                    ),
                ).toStrictEqual({ result: 1 });

                expect(
                    await evalSource(
                        `
                                $missing = @import "./missing.bconf" { optional }
                                result = $missing
                            `,
                        opts,
                    ),
                ).toStrictEqual({ result: {} });
            });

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

            test("evaluates the options block normally", async () => {
                const opts: EvaluatorOpts = {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader({ "/config.bconf": "a = 1" }),
                };

                await rejectSource(
                    `
                        $flag = false
                        $a = @import "./missing.bconf" { optional = $flag }
                    `,
                    /Missing test file/,
                    opts,
                );

                expect(
                    await evalSource(
                        `
                                $flag = true
                                ...@import "./missing.bconf" { optional = $flag }
                            `,
                        opts,
                    ),
                ).toStrictEqual({});

                await rejectSource(
                    '...@import "./missing.bconf" { optional = false }',
                    /Missing test file/,
                    opts,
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

            test.each([
                ['"yes"', "a string"],
                ["[]", "an array"],
            ])("rejects the non-boolean optional value %s", async (value, described) => {
                const error = await getRejection(
                    evalSource(`@import "./config.bconf" { optional = ${value} }`, withConfig),
                );

                expect(error.code).toBe("eval.invalid-argument");
                expect(error.reason).toBe(
                    `@import: option \`optional\` must be a boolean but found ${described}`,
                );
            });

            test("does not ignore syntax errors in an optional file", async () => {
                const error = await getRejection(
                    evalSource('...@import "./bad.bconf" { optional }', {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader({ "/bad.bconf": "a = ]" }),
                    }),
                );

                expect(error.code).toBe("syntax.unexpected");
            });

            test("does not ignore evaluation errors in an optional file", async () => {
                const error = await getRejection(
                    evalSource('...@import "./bad.bconf" { optional }', {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader({ "/bad.bconf": "a = $missing" }),
                    }),
                );

                expect(error.code).toBe("eval.undefined-variable");
            });

            test("rethrows a BconfError from the loader even when optional", async () => {
                const denied = new BconfError("eval.custom", "Files are not allowed");
                const error = await getRejection(
                    evalSource('...@import "./blocked.bconf" { optional }', {
                        filename: "/main.bconf",
                        loadFile: () => {
                            throw denied;
                        },
                    }),
                );

                expect(error).toBe(denied);
                expect(error.code).toBe("eval.custom");
                expect(error.reason).toBe("Files are not allowed");
            });

            test.each([
                [
                    "an unsupported path",
                    '...@import "ftp://example.com/a.bconf" { optional }',
                    {},
                    "eval.invalid-import",
                ],
                [
                    "no file loader",
                    '...@import "./a.bconf" { optional }',
                    { loadFile: null },
                    "eval.no-file-loader",
                ],
                [
                    "a circular import",
                    '...@import "./a.bconf" { optional }',
                    {
                        loadFile: makeResolvingLoader({
                            "/a.bconf": '...@import "./a.bconf" { optional }',
                        }),
                    },
                    "eval.circular-file",
                ],
                [
                    "a failed import in the file",
                    '...@import "./a.bconf" { optional }',
                    {
                        loadFile: makeResolvingLoader({
                            "/a.bconf": '...@import "./missing.bconf"',
                        }),
                    },
                    "eval.file-load-failed",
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

            test("still rejects a remote file importing a local file when optional", async () => {
                const error = await getRejection(
                    evalSource('...@import "file:///etc/a.bconf" { optional }', {
                        filename: "https://example.com/main.bconf",
                    }),
                );

                expect(error.code).toBe("eval.invalid-import");
            });
        });

        describe("Paths and loading", () => {
            test("uses the default loader when no loader is provided", async () => {
                await expect(
                    evalSource('@import "./base.bconf"', {
                        filename: "/does-not-exist/main.bconf",
                    }),
                ).rejects.toThrow(/Failed to load/);
            });

            test("detects a file that imports the root document", async () => {
                const files = {
                    "/main.bconf": `...@import "./other.bconf"`,
                    "/other.bconf": `...@import "./main.bconf"`,
                };

                await expect(
                    evalSource(files["/main.bconf"] ?? "", {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader(files),
                    }),
                ).rejects.toThrow(/Circular file evaluation/);
            });

            test("resolves dynamic file directive paths", async () => {
                const files = {
                    "/base.bconf": `host = "example.com"`,
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $base_path = "./base.bconf"
                                $config_path = "./config.bconf"
                                ...@import $base_path
                                $config = @import $config_path
                                result = $config.$host
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "example.com", result: "localhost" });
            });

            test("reports missing imports", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
            });

            test("rejects an @import statement because it produces a block", async () => {
                const error = await getRejection(
                    evalSource('@import "./config.bconf"', withConfig),
                );

                expect(error.code).toBe("eval.function-failed");
                expect(error.reason).toBe(
                    "Directive `@import` must produce no result as a statement but produced a block",
                );
            });

            test("rejects invalid @import arguments", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                await rejectSource("@import", /expects 1-2/);
                await rejectSource('@import "a" "b" "c"', /expects 1-2/);
                await rejectSource("@import 1", /must be a string path/);
                await rejectSource('@import "./config.bconf" 1', /must be a block/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
            });

            test.each([
                ["@import foo", "@import argument 1 must be a string path but found word `foo`"],
                [
                    '$s = { $host }\n@import "./config.bconf" $s',
                    "@import argument 2 must be a block but found a value of type `variable`",
                ],
            ])("reports the exact type mismatch for %j", async (source, reason) => {
                const error = await getRejection(evalSource(source, withConfig));

                expect(error.code).toBe("eval.type-mismatch");
                expect(error.reason).toBe(reason);
            });

            test.each([
                [
                    "ftp://x/y",
                    "Cannot import `ftp://x/y`: only paths and file:, http: and https: URLs can be imported",
                ],
                [
                    "data:text/plain,x",
                    "Cannot import `data:text/plain,x`: only paths and file:, http: and https: URLs can be imported",
                ],
                [
                    "blob:https://x/y",
                    "Cannot import `blob:https://x/y`: only paths and file:, http: and https: URLs can be imported",
                ],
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
                    "https://example.com/config/main.bconf",
                    "../b.bconf",
                    "https://example.com/b.bconf",
                ],
                [
                    "https://example.com/config/main.bconf",
                    "/b.bconf",
                    "https://example.com/b.bconf",
                ],
                [
                    "https://example.com/config/main.bconf",
                    "b.bconf?v=1",
                    "https://example.com/config/b.bconf?v=1",
                ],
                [
                    "https://example.com/main.bconf",
                    "//example.org/b.bconf",
                    "https://example.org/b.bconf",
                ],
                [
                    "https://example.com/main.bconf",
                    "http://example.org/b.bconf",
                    "http://example.org/b.bconf",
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
                    "file:///etc/a.bconf",
                    "Cannot import `file:///etc/a.bconf`: a remote file cannot import local files",
                ],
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
        test.each(["0.6", "0.6.0"])("accepts the supported version %s", async (version) => {
            expect(
                await evalSource(`@bconf { version = ${JSON.stringify(version)} }\na = 1`),
            ).toStrictEqual({ a: 1 });
        });

        test("accepts an empty options block", async () => {
            expect(await evalSource("@bconf {}\na = 1")).toStrictEqual({ a: 1 });
        });

        test("evaluates the options block normally", async () => {
            expect(await evalSource('$v = "0.6"\n@bconf { version = $v }\na = 1')).toStrictEqual({
                a: 1,
            });
        });

        test.each(["0.6.1", "0.7"])("rejects the unsupported version %s", async (version) => {
            const error = await getRejection(
                evalSource(`@bconf { version = ${JSON.stringify(version)} }`),
            );

            expect(error.code).toBe("eval.unsupported-version");
            expect(error.reason).toBe(
                `Unsupported bconf version \`${version}\`: supported versions are \`0.6.0\``,
            );
        });

        test.each(["0.06", "0.6.0.0"])("rejects the malformed version %j", async (version) => {
            const error = await getRejection(
                evalSource(`@bconf { version = ${JSON.stringify(version)} }`),
            );

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toBe(
                `@bconf: option \`version\` must be in the form \`major.minor\` or \`major.minor.patch\` but found \`${version}\``,
            );
        });

        test.each([
            ["6", "int (6)"],
            ["true", "boolean (true)"],
        ])("rejects the non-string version %s", async (value, described) => {
            const error = await getRejection(evalSource(`@bconf { version = ${value} }`));

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toBe(
                `@bconf: option \`version\` must be a string but found ${described}`,
            );
        });

        test("rejects unknown options", async () => {
            const error = await getRejection(evalSource("@bconf { other = 1 }"));

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toBe(
                "@bconf: only the option `version` is valid but found `other`",
            );
        });

        test("rejects invalid arguments", async () => {
            await rejectSource("@bconf", /expects 1 argument/);
            await rejectSource("@bconf 1", /must be a block/);

            const error = await getRejection(
                evalSource('$options = { version = "0.6" }\n@bconf $options'),
            );
            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe(
                "@bconf argument 1 must be a block but found a value of type `variable`",
            );
        });

        test("checks the imported file's own @bconf", async () => {
            const error = await getRejection(
                evalSource('@bconf { version = "0.6" }\n...@import "./bad.bconf"', {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader({
                        "/bad.bconf": '@bconf { version = "0.5.2" }',
                    }),
                }),
            );

            expect(error.code).toBe("eval.unsupported-version");
            expect(error.filename).toBe("/bad.bconf");
        });
    });

    describe("@export", () => {
        test("exports standalone variables from the calling scope", async () => {
            const files = {
                "/config.bconf": `
                        $host = "outer"
                        @export { $host }
                        wrap = {
                            $inner = 2
                            @export { $inner }
                        }
                    `,
            };

            expect(
                await evalSource(
                    `
                            $config = @import "./config.bconf"
                            ...$config
                            host = $config.$host
                            inner = $config.$inner
                        `,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                ),
            ).toStrictEqual({ wrap: {}, host: "outer", inner: 2 });
        });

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

        test.each([
            ["$n = 1", 1],
            ["$n.key = 1", { key: 1 }],
            ["$n ?= 1", 1],
        ])("accepts the assignment %s", async (item, expected) => {
            const files = { "/config.bconf": `@export { ${item} }` };

            expect(
                await evalSource(`$config = @import "./config.bconf"\nvalue = $config.$n`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: expected });
        });

        test("keeps variables declared in the export block private", async () => {
            await rejectSource("@export { $n = 1 }\nvalue = $n", /Undefined variable/);
        });

        test("lets later items read variables declared earlier", async () => {
            const files = { "/config.bconf": `@export { $n = 1; $m = $n }` };

            expect(
                await evalSource(`$config = @import "./config.bconf"\nvalue = $config.$m`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: 1 });
        });

        test("captures each value when its item is evaluated", async () => {
            const files = { "/config.bconf": `@export { $n = 1; $m = $n; $n = 2 }` };

            expect(
                await evalSource(
                    `$config = @import "./config.bconf"\nn = $config.$n\nm = $config.$m`,
                    {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader(files),
                    },
                ),
            ).toStrictEqual({ n: 2, m: 1 });
        });

        test.each([
            ["@export { $n = 1 }\n@export { $n = 2 }"],
            ["$n = 1\n@export { $n }\n$n = 2\n@export { $n }"],
        ])("replaces an earlier export: %s", async (source) => {
            const files = { "/config.bconf": source };

            expect(
                await evalSource(`$config = @import "./config.bconf"\nvalue = $config.$n`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: 2 });
        });

        test.each(["key = 1", "...$rest", '@import "./other.bconf"'])(
            "rejects the item %s",
            async (item) => {
                const error = await getRejection(evalSource(`@export { ${item} }`));

                expect(error.code).toBe("eval.invalid-argument");
            },
        );

        test.each([
            ['$missing; $b = ref("nope")', "eval.undefined-variable"],
            ['$a = ref("nope"); 5', "eval.undefined-key"],
        ])("reports the first invalid item of %s", async (items, code) => {
            const error = await getRejection(evalSource(`@export { ${items} }`));

            expect(error.code).toBe(code);
        });

        test("locates invalid items at the item", async () => {
            const simple = await getRejection(evalSource("@export { key = 1 }"));
            expect(simple.loc?.offset).toBe(10);

            const complex = await getRejection(evalSource("@export { ...$rest }"));
            expect(complex.loc?.offset).toBe(10);
        });

        test("rejects invalid @export arguments", async () => {
            await rejectSource("@export", /expects 1 argument/);
            await rejectSource("@export 1", /must be a block/);
            await rejectSource('@export "value"', /must be a block/);
        });

        test("rejects a variable as the @export argument", async () => {
            const error = await getRejection(evalSource("$v = { $a = 1 }\n@export $v"));

            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe(
                "@export argument 1 must be a block but found a value of type `variable`",
            );
        });
    });
});
