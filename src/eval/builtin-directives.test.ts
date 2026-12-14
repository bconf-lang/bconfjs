import { describe, expect, test } from "vitest";
import { evalSource, getRejection, rejectSource } from "../../test/helpers.ts";
import type { EvaluatorOpts, FileLoader } from "./types.d.ts";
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
                                @import "./base.bconf"
                                port = 9000
                                root_env = $env
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "example.com", port: 9000, root_env: "dev" });
            });

            test("merges @import append assignments without reapplying them", async () => {
                const files = {
                    "/base.bconf": `
                            list << 1
                            nested { list << 1 }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./base.bconf"
                                list << 2
                                nested.list << 2
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ list: [1, 2], nested: { list: [1, 2] } });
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
                const files = { "/base.bconf": `cfg { $secret = 1; a = 2 }` };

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
                                wrap {
                                    @import "./base.bconf"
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
                            $copy.nested.list << 3
                            ...$copy
                            nested.value = 20
                            list[1] = 20
                            nested.list << 4
                        `,
                    "/reader.bconf": `@import "./base.bconf"`,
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

            test.for(["a.$$p", "a.b.$$q", "l[0].$$p"])(
                "hides the private variable at %s in an imported file",
                async (path) => {
                    await rejectSource(
                        `$v = @import "./base.bconf"\nvalue = $v.${path}`,
                        /Undefined variable/,
                        {
                            filename: "/main.bconf",
                            loadFile: makeResolvingLoader({
                                "/base.bconf":
                                    "a = { $$p = 1; b = { $$q = 2 } }; l = [{ $$p = 1 }]",
                            }),
                        },
                    );
                },
            );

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
                                @import "./config.bconf"
                                before = $exported.shown
                                $exported.shown = 3
                                changed = $exported.shown
                                @import "./config.bconf"
                                fresh = $exported.shown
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
                                @import "./config.bconf"
                                server.host = $host
                                server.port = $port
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ server: { host: "localhost", port: 8080 } });
            });

            test("imports constants as constants", async () => {
                const files = {
                    "/config.bconf": `
                            $$HOST = "constant"
                            @export { $$HOST }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./config.bconf"
                                value = $$HOST
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ value: "constant" });

                await rejectSource(
                    `
                            @import "./config.bconf"
                            $$HOST = "changed"
                        `,
                    /Cannot modify constant/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });

            test("rejects merging a constant into a block that already declares it", async () => {
                const files = {
                    "/config.bconf": `
                            $$K = 1
                            @export { $$K }
                        `,
                };

                await rejectSource(
                    `
                            @import "./config.bconf"
                            @import "./config.bconf"
                        `,
                    /Cannot modify constant/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );

                expect(
                    await evalSource(
                        `
                                one { @import "./config.bconf"; k = $$K }
                                two { @import "./config.bconf"; k = $$K }
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ one: { k: 1 }, two: { k: 1 } });
            });

            test("allows imported variables to be reassigned", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./config.bconf"
                                $host = "example.com"
                                result = $host
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ result: "example.com" });
            });

            test("writes through imported variable keys", async () => {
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
                                host = $cfg.$host
                                port = $cfg.$port
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "example.com", port: 8080 });

                await rejectSource(
                    `
                            $cfg = @import "./config.bconf"
                            $cfg.$new = 1
                        `,
                    /Undefined variable/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });
        });

        describe("Selections", () => {
            test.each(["$server_host = $host", 'ignored = "value"; $host'])(
                "rejects the assignment in { %s }",
                async (selection) => {
                    await rejectSource(
                        `@import "./config.bconf" { ${selection} }`,
                        /a selected key must be a single name without a value/,
                        {
                            filename: "/main.bconf",
                            loadFile: makeResolvingLoader({
                                "/config.bconf": '$host = "localhost"; @export { $host }',
                            }),
                        },
                    );
                },
            );

            test("selects a quoted key with an embedded value", async () => {
                const files = { "/config.bconf": `a = 1\nb = 2` };

                expect(
                    await evalSource('$key = "b"\n@import "./config.bconf" { "${$key}" }', {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader(files),
                    }),
                ).toStrictEqual({ b: 2 });

                await rejectSource(
                    '$key = ""\n@import "./config.bconf" { "${$key}" }',
                    /cannot resolve to an empty string/,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                );
            });

            test.each(["a.b", "a[0]"])("rejects the selected key %s", async (selection) => {
                await rejectSource(
                    `@import "./config.bconf" { ${selection} }`,
                    /a selected key must be a single name/,
                    {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader({ "/config.bconf": "a = { b = 1 }\nc = 2" }),
                    },
                );
            });

            test("selects the same item twice without error", async () => {
                const files = {
                    "/config.bconf": `
                            host = "localhost"
                            $$K = "constant"
                            $env = "prod"
                            @export { $$K; $env }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./config.bconf" { host; host; $$K; $$K; $env; $env }
                                value = $$K
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "localhost", value: "constant" });
            });

            test("selects values and exported variables by name", async () => {
                const files = {
                    "/config.bconf": `
                            host = "localhost"
                            port = 8080
                            $env = "prod"
                            $secret = "hidden"
                            @export { $env; $secret }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./config.bconf" { host; $env }
                                result = $env
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "localhost", result: "prod" });
            });

            test("captures unselected values and variables in a rest binding", async () => {
                const files = {
                    "/base.bconf": `
                            host = "localhost"
                            port = 8080
                            $debug = true
                            $level = "info"
                            @export { $debug; $level }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                @import "./base.bconf" { host; $level; ...$rest }
                                ...$rest
                                debug = $rest.$debug
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ host: "localhost", port: 8080, debug: true });
            });

            test("keeps both channels on a rest binding in value form", async () => {
                const files = {
                    "/base.bconf": `
                            host = "localhost"
                            port = 8080
                            $debug = true
                            $level = "info"
                            @export { $debug; $level }
                        `,
                };

                expect(
                    await evalSource(
                        `
                                $cfg = @import "./base.bconf" { host; $level; ...$rest }
                                ...$cfg.$rest
                                debug = $cfg.$rest.$debug
                                level = $cfg.$level
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({ port: 8080, debug: true, level: "info" });
            });

            test("imports nothing for an empty selection", async () => {
                let calls = 0;
                const files = {
                    "/config.bconf": `
                            host = "localhost"
                            value = count()
                            $env = "prod"
                            @export { $env }
                        `,
                };
                const opts: EvaluatorOpts = {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                    modifiers: {
                        count: (): number => {
                            calls += 1;
                            return calls;
                        },
                    },
                };

                expect(
                    await evalSource(
                        `
                                @import "./config.bconf" { }
                                result = 1
                            `,
                        opts,
                    ),
                ).toStrictEqual({ result: 1 });
                expect(calls).toBe(1);

                await rejectSource(
                    `
                        @import "./config.bconf" { }
                        result = $env
                    `,
                    /Undefined variable/,
                    opts,
                );
            });

            test("rejects invalid rest bindings", async () => {
                const files = {
                    "/config.bconf": `host = "localhost"`,
                };

                await rejectSource('@import "./config.bconf" { ...host }', /identifier `host`/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
                await rejectSource('@import "./config.bconf" { ...$rest[0] }', /rest binding/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
                await rejectSource('@import "./config.bconf" { ...$rest; host }', /rest binding/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
            });

            test("keeps selected values in selection order", async () => {
                const result = await evalSource('@import "./config.bconf" { b; a }', {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader({ "/config.bconf": "a = 1\nb = 2" }),
                });

                expect(Object.keys(result as Record<string, number>)).toStrictEqual(["b", "a"]);
            });

            test("copies a rest binding before writing into it", async () => {
                const files = {
                    "/base.bconf": `list = [1, 2]\nnested = { list = [1] }`,
                    "/rest.bconf": `
                            @import "./base.bconf" { list; ...$rest }
                            $rest.nested.list[0] = 9
                            restNested = $rest.nested
                        `,
                };

                expect(
                    await evalSource(
                        `
                                mutated = @import "./rest.bconf"
                                original = @import "./base.bconf"
                            `,
                        { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                    ),
                ).toStrictEqual({
                    mutated: { list: [1, 2], restNested: { list: [9] } },
                    original: { list: [1, 2], nested: { list: [1] } },
                });
            });

            test.each([
                ["@foo", "@import: only keys, variables, and a rest binding are allowed"],
                ["...$a; ...$b", "@import: a rest binding must be the last item"],
                ["...$a.b", "@import: a rest binding must use a variable key"],
                ["$port.x", "@import: a selected key must be a single name without a value"],
            ])("rejects the selection item %s", async (selection, reason) => {
                const error = await getRejection(
                    evalSource(`@import "./config.bconf" { ${selection} }`, withConfig),
                );

                expect(error.code).toBe("eval.invalid-argument");
                expect(error.reason).toBe(reason);
            });

            test("rejects a rest binding named like a selected constant", async () => {
                const error = await getRejection(
                    evalSource('@import "./config.bconf" { $$rest; ...$$rest }', {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader({
                            "/config.bconf": "$$rest = 1\n@export { $$rest }",
                        }),
                    }),
                );

                expect(error.code).toBe("eval.constant-assignment");
                expect(error.reason).toBe("Cannot modify constant `$$rest`");
            });

            test("binds a constant rest", async () => {
                expect(
                    await evalSource(
                        '@import "./config.bconf" { timeout; ...$$rest }\nvalue = $$rest.$port',
                        withConfig,
                    ),
                ).toStrictEqual({ timeout: 30, value: 1 });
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
                    "/main.bconf": `@import "./other.bconf"`,
                    "/other.bconf": `@import "./main.bconf"`,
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
                                @import $base_path
                                @import $config_path
                                result = $host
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

                await rejectSource(`@import "./config.bconf" { $missing }`, /not exported/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });

                await rejectSource(
                    `@import "./config.bconf" { missing }`,
                    /Undefined key `missing`/,
                    {
                        filename: "/main.bconf",
                        loadFile: makeResolvingLoader(files),
                    },
                );

                await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                });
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
                ["@import foo", "@import argument 1 must be a string path but found an identifier"],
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
                const value = await evalSource(`@import ${JSON.stringify(specifier)}`, {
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

                const value = await evalSource(`@import ${JSON.stringify(path)}`, {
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

    describe("@export", () => {
        test("exports standalone variables from the calling scope", async () => {
            const files = {
                "/config.bconf": `
                        $host = "outer"
                        @export { $host }
                        wrap {
                            $inner = 2
                            @export { $inner }
                        }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            host = $host
                            inner = $inner
                        `,
                    { filename: "/main.bconf", loadFile: makeResolvingLoader(files) },
                ),
            ).toStrictEqual({ wrap: {}, host: "outer", inner: 2 });
        });

        test("a standalone variable never refers to one declared in the export block", async () => {
            await rejectSource("@export { $a = 1; $a }", /Undefined variable/);

            const files = { "/config.bconf": `$a = 5\n@export { $a = 1; $a }` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $a`, {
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
            ["$n << 1", [1]],
            ["$n.key = 1", { key: 1 }],
            ["$n { key = 1 }", { key: 1 }],
            ["$n ?= 1", 1],
        ])("accepts the assignment %s", async (item, expected) => {
            const files = { "/config.bconf": `@export { ${item} }` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $n`, {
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
                await evalSource(`@import "./config.bconf"\nvalue = $m`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: 1 });
        });

        test("captures each value when its item is evaluated", async () => {
            const files = { "/config.bconf": `@export { $n = 1; $m = $n; $n = 2 }` };

            expect(
                await evalSource(`@import "./config.bconf"\nn = $n\nm = $m`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ n: 2, m: 1 });
        });

        test("does not conflict with a constant of the same name in the calling scope", async () => {
            const files = { "/config.bconf": `$$K = 1\n@export { $$K = 2 }\nroot = $$K` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $$K`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ root: 1, value: 2 });
        });

        test.each([
            ["@export { $n = 1 }\n@export { $n = 2 }"],
            ["$n = 1\n@export { $n }\n$n = 2\n@export { $n }"],
        ])("replaces an earlier export: %s", async (source) => {
            const files = { "/config.bconf": source };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $n`, {
                    filename: "/main.bconf",
                    loadFile: makeResolvingLoader(files),
                }),
            ).toStrictEqual({ value: 2 });
        });

        test.each(["@export { $$K = 1; $$K = 2 }", "@export { $$K = 1 }\n@export { $$K = 2 }"])(
            "rejects exporting a constant twice: %s",
            async (source) => {
                const error = await getRejection(evalSource(source));

                expect(error.code).toBe("eval.constant-assignment");
            },
        );

        test.each(["key = 1", "...$rest", '@import "./other.bconf"'])(
            "rejects the item %s",
            async (item) => {
                const error = await getRejection(evalSource(`@export { ${item} }`));

                expect(error.code).toBe("eval.invalid-argument");
            },
        );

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
