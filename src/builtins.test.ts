import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ErrorCode } from "./errors.js";
import { parse } from "./parser.js";
import { EvaluationError, evaluate } from "./evaluator.js";
import type { EvaluatorOpts } from "./types/options.js";
import type { FileLoader } from "./types/evaluation.js";

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    return evaluate(parse(source).document, opts);
}

/**
 * @param {string} source
 * @param {RegExp | typeof EvaluationError} matcher
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<void>}
 */
async function rejectSource(
    source: string,
    matcher: RegExp | typeof EvaluationError,
    opts?: EvaluatorOpts,
): Promise<void> {
    await assert.rejects(evalSource(source, opts), matcher);
}

/**
 * @param {Record<string, string>} files
 * @returns {FileLoader}
 */
function makeLoader(files: Record<string, string>): FileLoader {
    return (specifier, from) => {
        const id = from === undefined ? specifier : new URL(specifier, `file://${from}`).pathname;
        const source = files[id];

        if (source === undefined) {
            throw new Error(`Missing test file ${id}`);
        }

        return { id, source };
    };
}

describe("Built-in modifiers", () => {
    describe("Reference and environment", () => {
        test("ref and defined support paths, null, and deep copies", async () => {
            assert.deepEqual(
                await evalSource(`
                        server.port = 8080
                        server.timeout = null
                        hosts[0] = "localhost"
                        config = { nested = { x = 1 } }
                        port = ref("server.port")
                        timeout = ref("server.timeout")
                        host = ref("hosts[0]")
                        last = ref("hosts[-1]")
                        has_port = defined("server.port")
                        has_timeout = defined("server.timeout")
                        has_missing = defined("server.missing")
                        has_host = defined("hosts[0]")
                        has_missing_index = defined("hosts[1]")
                        copy = ref("config")
                        copy.nested.x = 2
                        original = ref("config.nested.x")
                    `),
                {
                    server: { port: 8080, timeout: null },
                    hosts: ["localhost"],
                    config: { nested: { x: 1 } },
                    port: 8080,
                    timeout: null,
                    host: "localhost",
                    last: "localhost",
                    has_port: true,
                    has_timeout: true,
                    has_missing: false,
                    has_host: true,
                    has_missing_index: false,
                    copy: { nested: { x: 2 } },
                    original: 1,
                },
            );

            await rejectSource('value = ref("missing.path")', /does not exist/);
            await rejectSource('value = defined("a..b")', /Invalid key path/);
            await rejectSource('value = ref("a // x")', /Invalid key path/);
            await rejectSource('value = defined("a // x")', /Invalid key path/);
        });

        test("ref resolves quoted keys and root paths from nested blocks", async () => {
            assert.deepEqual(
                await evalSource(`
                        "host name" = "localhost"
                        root_port = 8080
                        block {
                            host = ref("\\"host name\\"")
                            port = ref("root_port")
                        }
                    `),
                {
                    "host name": "localhost",
                    root_port: 8080,
                    block: { host: "localhost", port: 8080 },
                },
            );
        });

        test("reads environment variables", async () => {
            assert.deepEqual(
                await evalSource(`value = env("APP_ENV")`, {
                    env: { APP_ENV: "prod" },
                }),
                { value: "prod" },
            );
        });

        test("throws when an environment variable is missing", async () => {
            await assert.rejects(
                evalSource(`value = env("MISSING")`, { env: {} }),
                EvaluationError,
            );
        });
    });

    describe("Conversions", () => {
        test("converts all primitive values", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = string(42)
                        b = string(-1.5)
                        c = string(1.0)
                        d = string(true)
                        e = string(null)
                        f = number(true)
                        g = number(false)
                        h = number(null)
                        i = number("3.14")
                        j = number("1_000")
                        k = number("2e2")
                        l = int(3.9)
                        m = int(-3.9)
                        n = int("1.9e1")
                        o = float(5)
                        p = float("3.14")
                        q = bool("")
                        r = bool("x")
                        s = bool(0)
                        t = bool(-1)
                        u = bool(null)
                        v = eq(float(5), 5)
                        w = eq(number("3.14"), 3.14)
                    `),
                {
                    a: "42",
                    b: "-1.5",
                    c: "1.0",
                    d: "true",
                    e: "null",
                    f: 1,
                    g: 0,
                    h: 0,
                    i: 3.14,
                    j: 1000,
                    k: 200,
                    l: 3,
                    m: -3,
                    n: 19,
                    o: 5,
                    p: 3.14,
                    q: false,
                    r: true,
                    s: false,
                    t: true,
                    u: false,
                    v: false,
                    w: true,
                },
            );
        });

        test("parses valid numeric strings and preserves numeric types", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = number("+1")
                        b = number("1e+2")
                        c = number("1.2E-3")
                        d = number("1_000_000")
                        e = number("5_349.123_456")
                        f = eq(number("1"), 1)
                        g = eq(number("1.0"), 1)
                        h = int("2.9e1")
                        i = float("+2e2")
                    `),
                {
                    a: 1,
                    b: 100,
                    c: 0.0012,
                    d: 1_000_000,
                    e: 5_349.123_456,
                    f: true,
                    g: false,
                    h: 29,
                    i: 200,
                },
            );
        });

        test("converts booleans, nulls, and floats consistently", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = float(true)
                        b = float(false)
                        c = float(null)
                        d = bool(0.0)
                        e = bool(-0.0)
                        f = bool(2.5)
                        g = string(0.0)
                        h = string(-0.0)
                        i = string(1e3)
                    `),
                {
                    a: 1,
                    b: 0,
                    c: 0,
                    d: false,
                    e: false,
                    f: true,
                    g: "0.0",
                    h: "-0.0",
                    i: "1000.0",
                },
            );
        });

        test("rejects invalid conversion inputs", async () => {
            await rejectSource("value = string({})", /Cannot convert .* to a string/);
            await rejectSource("value = string([1])", /Cannot convert .* to a string/);
            await rejectSource('value = number("12px")', /is not a valid number/);
            await rejectSource('value = number("1__0")', /is not a valid number/);
            await rejectSource('value = int("4.")', /is not a valid number/);
            await rejectSource('value = float("_1")', /is not a valid number/);
            await rejectSource("value = bool({})", /Cannot convert .* to a boolean/);
        });
        test("rejects malformed numeric strings", async () => {
            const invalid = [
                "07",
                "1.",
                ".1",
                "4e",
                "4e1.2",
                "_1",
                "1_",
                "1__0",
                "NaN",
                "Infinity",
            ];

            await Promise.all(
                invalid.map((source) =>
                    rejectSource(`value = number("${source}")`, /is not a valid number/),
                ),
            );
        });
    });

    describe("Comparisons and logic", () => {
        test("supports comparisons, logic, and coalescing", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = eq("x", "x")
                        b = eq(1, 1.0)
                        c = eq(1, "1")
                        d = eq(null, null)
                        e = eq({}, {})
                        f = eq([1], [1])
                        g = lt(1, 2)
                        h = gt(2, 1)
                        i = not(false)
                        $flags = [true, true]
                        j = all(...$flags, true)
                        k = some(...[false, false], true)
                        l = coalesce(null, null, "x")
                        m = lt(1.5, 2.5)
                        n = gt(2.5, 1.5)
                        o = not(true)
                        p = all(true, false)
                        q = some(false, false)
                        r = coalesce({ a = 1 }, "x")
                        s = coalesce([1], "x")
                        t = eq(-0.0, 0.0)
                    `),
                {
                    a: true,
                    b: false,
                    c: false,
                    d: true,
                    e: false,
                    f: false,
                    g: true,
                    h: true,
                    i: true,
                    j: true,
                    k: true,
                    l: "x",
                    m: true,
                    n: true,
                    o: false,
                    p: false,
                    q: false,
                    r: { a: 1 },
                    s: [1],
                    t: true,
                },
            );

            await rejectSource('value = lt("1", 2)', /must be a number/);
            await rejectSource('value = gt(1, "2")', /must be a number/);
            await rejectSource("value = not(1)", /must be a boolean/);
            await rejectSource("value = all(true, 1)", /must be a boolean/);
            await rejectSource("value = some(false, 0)", /must be a boolean/);
            await rejectSource("value = all(false, 1)", /must be a boolean/);
            await rejectSource("value = some(true, 0)", /must be a boolean/);
            await rejectSource("value = coalesce(null, null)", /non-null/);
        });
    });

    describe("Collections", () => {
        test("supports collection helpers", async () => {
            assert.deepEqual(
                await evalSource(`
                        $cfg = { host = "localhost"; port = 8080; tls = { enabled = true } }
                        a = keys($cfg)
                        b = values($cfg)
                        c = entries($cfg)
                        d = keys({})
                        e = values({})
                        f = entries({})
                        copy = values($cfg)
                        copy[2].enabled = false
                        original = $cfg.tls.enabled
                        g = contains("hello world", "world")
                        h = contains([1, 2, 3], 2)
                        i = contains([1, 2], {})
                        j = contains([1, "x"], null)
                        k = len("hello")
                        l = len("😀")
                        m = len([])
                        n = contains("", "")
                        o = contains("abc", "")
                        p = contains([], 1)
                        q = contains([null], null)
                        r = contains(["a"], "a")
                        s = len("")
                    `),
                {
                    a: ["host", "port", "tls"],
                    b: ["localhost", 8080, { enabled: true }],
                    c: [
                        ["host", "localhost"],
                        ["port", 8080],
                        ["tls", { enabled: true }],
                    ],
                    d: [],
                    e: [],
                    f: [],
                    copy: ["localhost", 8080, { enabled: false }],
                    original: true,
                    g: true,
                    h: true,
                    i: false,
                    j: false,
                    k: 5,
                    l: 1,
                    m: 0,
                    n: true,
                    o: true,
                    p: false,
                    q: true,
                    r: true,
                    s: 0,
                },
            );

            await rejectSource('value = contains("hello", 1)', /requires a string value/);
            await rejectSource('value = contains(42, "x")', /expects a string or array/);
            await rejectSource('value = len("x", "y")', /expects 1/);
            await rejectSource("value = len({})", /expects a string or array/);
            await rejectSource("value = keys([1])", /must be a block/);
            await rejectSource("value = values([1])", /must be a block/);
            await rejectSource("value = entries([1])", /must be a block/);
        });
    });

    describe("String helpers", () => {
        test("supports string helpers", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = trim("  hello  ")
                        b = trim("  hello  ", "start")
                        c = trim("  hello  ", "end")
                        d = lower("ABC")
                        e = upper("abc")
                        f = trim("  hello  ", "both")
                        g = lower("HÉLLO")
                        h = upper("héllo")
                    `),
                {
                    a: "hello",
                    b: "hello  ",
                    c: "  hello",
                    d: "abc",
                    e: "ABC",
                    f: "hello",
                    g: "héllo",
                    h: "HÉLLO",
                },
            );

            await rejectSource('value = trim("x", "all")', /side must be/);
            await rejectSource("value = trim(42)", /must be a string/);
            await rejectSource("value = lower(42)", /must be a string/);
            await rejectSource("value = upper(42)", /must be a string/);
        });

        test("trim uses Unicode White_Space and keeps U+FEFF", async () => {
            assert.deepEqual(
                await evalSource(String.raw`
                        a = trim("\u0085\u0085hello\u0085", "both")
                        b = trim("\u0085hello", "start")
                        c = trim("hello\u0085", "end")
                        d = trim("\uFEFFhello\uFEFF", "both")
                    `),
                {
                    a: "hello",
                    b: "hello",
                    c: "hello",
                    d: "\uFEFFhello\uFEFF",
                },
            );
        });
    });

    describe("Numeric helpers", () => {
        test("supports numeric helpers and validates their arguments", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = min(3, 1, 2)
                        b = min(3.14, 2.71)
                        c = max(3, 1, 2)
                        d = max(3.14, 2.71)
                        e = clamp(5, 1, 10)
                        f = clamp(0, 1, 10)
                        g = clamp(15, 1, 10)
                        h = clamp(1, 1, 10)
                        i = clamp(10, 1, 10)
                        j = min(3)
                        k = max(3)
                        l = min(3.14)
                        m = max(2.71)
                        n = clamp(-0.5, 0, 1)
                        o = clamp(0.5, 0, 1)
                    `),
                {
                    a: 1,
                    b: 2.71,
                    c: 3,
                    d: 3.14,
                    e: 5,
                    f: 1,
                    g: 10,
                    h: 1,
                    i: 10,
                    j: 3,
                    k: 3,
                    l: 3.14,
                    m: 2.71,
                    n: 0,
                    o: 0.5,
                },
            );

            await rejectSource('value = min("1", 2)', /must be a number/);
            await rejectSource('value = max(1, "2")', /must be a number/);
            await rejectSource('value = clamp("5", 1, 10)', /must be a number/);
            await rejectSource("value = min()", /at least 1/);
            await rejectSource("value = max()", /at least 1/);
            await rejectSource("value = clamp(1, 2)", /expects 3/);
            await rejectSource("value = clamp(5, 10, 1)", /min to be less than or equal to max/);
        });
    });

    describe("Argument validation", () => {
        test("rejects invalid built-in arity", async () => {
            await rejectSource("value = eq(1)", /expects 2/);
            await rejectSource("value = len()", /expects 1/);
            await rejectSource("value = all()", /at least 1/);
            await rejectSource("value = env()", /expects 1/);
            await rejectSource("value = ref()", /expects 1/);
            await rejectSource("value = defined()", /expects 1/);
            await rejectSource('value = trim("a", "b", "c")', /expects 1-2/);
            await rejectSource("value = coalesce()", /at least 1/);
            await rejectSource("value = string(1, 2)", /expects 1/);
            await rejectSource("value = bool()", /expects 1/);
            await rejectSource("value = number(1, 2)", /expects 1/);
            await rejectSource('value = contains("a")', /expects 2/);
            await rejectSource("value = clamp(1)", /expects 3/);
            await rejectSource("value = clamp(1, 2, 3, 4)", /expects 3/);
            await rejectSource('value = env("A", "B")', /expects 1/);
        });
    });
});

describe("Built-in directives", () => {
    describe("@import values", () => {
        test("evaluates @import in isolation before merging", async () => {
            const files = {
                "/base.bconf": `
                        $env = "prod"
                        host = (eq($env, "prod") => "example.com" | "localhost")
                        port = 8080
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            $env = "dev"
                            @import "./base.bconf"
                            port = 9000
                            root_env = $env
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "example.com", port: 9000, root_env: "dev" },
            );
        });

        test("merges @import append assignments without reapplying them", async () => {
            const files = {
                "/base.bconf": `
                        list << 1
                        nested { list << 1 }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./base.bconf"
                            list << 2
                            nested.list << 2
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { list: [1, 2], nested: { list: [1, 2] } },
            );
        });

        test("keeps imported values limited to resolved key-values", async () => {
            const files = {
                "/base.bconf": `
                        $secret = 1
                        nested = { $inner = 2; value = 3 }
                        host = "example.com"
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            $x = @import "./base.bconf"
                            result = $x
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { result: { nested: { value: 3 }, host: "example.com" } },
            );

            await rejectSource(
                `
                        $x = @import "./base.bconf"
                        leak = $x.$secret
                    `,
                /Undefined block variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );

            await rejectSource(
                `
                        $x = @import "./base.bconf"
                        leak = $x.nested.$inner
                    `,
                /Undefined block variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("inserts @import output into the current block", async () => {
            const files = {
                "/base.bconf": `host = "example.com"`,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            wrap {
                                @import "./base.bconf"
                                local = 1
                            }
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { wrap: { host: "example.com", local: 1 } },
            );
        });
    });

    describe("@import", () => {
        test("imports exported variables", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf"
                            server.host = $host
                            server.port = $port
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { server: { host: "localhost", port: 8080 } },
            );
        });

        test("rejects aliased selections", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            await rejectSource(
                `
                    @import "./config.bconf" { $server_host = $host }
                `,
                /@import selection/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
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

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf" { host; $env }
                            result = $env
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "localhost", result: "prod" },
            );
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

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./base.bconf" { host; $level; ...$rest }
                            ...$rest
                            debug = $rest.$debug
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "localhost", port: 8080, debug: true },
            );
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

            assert.deepEqual(
                await evalSource(
                    `
                            $cfg = @import "./base.bconf" { host; $level; ...$rest }
                            ...$cfg.$rest
                            debug = $cfg.$rest.$debug
                            level = $cfg.$level
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { port: 8080, debug: true, level: "info" },
            );
        });

        test("imports nothing for an empty selection", async () => {
            const files = {
                "/config.bconf": `
                        host = "localhost"
                        $env = "prod"
                        @export { $env }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf" { }
                            result = 1
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { result: 1 },
            );

            await rejectSource(
                `
                    @import "./config.bconf" { }
                    result = $env
                `,
                /Undefined variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("rejects invalid rest bindings", async () => {
            const files = {
                "/config.bconf": `host = "localhost"`,
            };

            await rejectSource(
                '@import "./config.bconf" { ...host }',
                /modifier name/,
                {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                },
            );
            await rejectSource(
                '@import "./config.bconf" { ...$rest[0] }',
                /rest binding/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
            await rejectSource(
                '@import "./config.bconf" { ...$rest; host }',
                /rest binding/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("supports @import as a value with variable access", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            $cfg = @import "./config.bconf"
                            result = $cfg.$host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { result: "localhost" },
            );
        });

        test("rejects assignments in @import selections", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            await rejectSource(
                `
                    @import "./config.bconf" { ignored = "value"; $host }
                `,
                /@import selection/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("writes through imported variable keys", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            $cfg = @import "./config.bconf"
                            $cfg.$host = "example.com"
                            host = $cfg.$host
                            port = $cfg.$port
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "example.com", port: 8080 },
            );

            await rejectSource(
                `
                        $cfg = @import "./config.bconf"
                        $cfg.$new = 1
                    `,
                /Undefined block variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("allows imported variables to be reassigned", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf"
                            $host = "example.com"
                            result = $host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { result: "example.com" },
            );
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
                loadFile: makeLoader(files),
            });

            await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
        });
        test("rejects invalid @import arguments", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            await rejectSource("@import", /expects a path/);
            await rejectSource('@import "a" "b" "c"', /expects a path/);
            await rejectSource("@import 1", /expects a string path/);
            await rejectSource('@import "./config.bconf" 1', /selection must be a block/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
        });

        test("imports constants as constants", async () => {
            const files = {
                "/config.bconf": `
                        $$HOST = "constant"
                        @export { $$HOST }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf"
                            value = $$HOST
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { value: "constant" },
            );

            await rejectSource(
                `
                        @import "./config.bconf"
                        $$HOST = "changed"
                    `,
                /Cannot reassign constant/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });
    });

    describe("@export", () => {
        test("supports @export inline assignments and ignores non-variables", async () => {
            const files = {
                "/config.bconf": `
                        @export {
                            $host = "inline"
                            $alias = $host
                            ignored = "value"
                        }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            @import "./config.bconf"
                            host = $host
                            alias = $alias
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "inline", alias: "inline" },
            );
        });

        test("rejects duplicate and undefined exports", async () => {
            await rejectSource(
                `
                        $host = "localhost"
                        @export { $host; $host }
                    `,
                /already exported/,
            );

            await rejectSource("@export { $missing }", /Cannot export undefined variable/);
        });
        test("rejects invalid @export arguments", async () => {
            await rejectSource("@export", /expects one variable block/);
            await rejectSource("@export 1", /expects one variable block/);
            await rejectSource('@export "value"', /expects one variable block/);
        });
    });

    describe("File loading", () => {
        test("throws when file access is disabled", async () => {
            await assert.rejects(
                evalSource('@import "./base.bconf"', { loadFile: null }),
                /No file loader/,
            );
        });

        test("uses the default loader when no loader is provided", async () => {
            await assert.rejects(
                evalSource('@import "./base.bconf"', { filename: "/does-not-exist/main.bconf" }),
                /Failed to load/,
            );
        });

        test("detects a file that imports the root document", async () => {
            const files = {
                "/main.bconf": `@import "./other.bconf"`,
                "/other.bconf": `@import "./main.bconf"`,
            };

            await assert.rejects(
                evalSource(files["/main.bconf"] ?? "", {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
                /Circular file evaluation/,
            );
        });

        test("resolves dynamic file directive paths", async () => {
            const files = {
                "/base.bconf": `host = "example.com"`,
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            assert.deepEqual(
                await evalSource(
                    `
                            $base_path = "./base.bconf"
                            $config_path = "./config.bconf"
                            @import $base_path
                            @import $config_path
                            result = $host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
                { host: "example.com", result: "localhost" },
            );
        });

        test("reports a missing imported file", async () => {
            await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                filename: "/main.bconf",
                loadFile: makeLoader({}),
            });
        });
    });
});

describe("Evaluation error details", () => {
    test("unknown modifiers carry code, location, and filename", async () => {
        await assert.rejects(evalSource("value = nope(1)", { filename: "main.bconf" }), (error) => {
            assert.ok(error instanceof EvaluationError);
            assert.equal(error.code, ErrorCode.EVAL_UNKNOWN_MODIFIER);
            assert.equal(error.filename, "main.bconf");
            assert.deepEqual(error.loc, { offset: 8, row: 1, col: 9 });
            return true;
        });
    });

    test("index out-of-bounds errors include the index and length", async () => {
        await assert.rejects(evalSource("$arr = [1, 2]\nvalue = $arr[5]"), (error) => {
            assert.ok(error instanceof EvaluationError);
            assert.equal(error.code, ErrorCode.EVAL_INDEX_OUT_OF_BOUNDS);
            assert.equal(error.params.index, 5);
            assert.equal(error.params.length, 2);
            return true;
        });
    });

    test("wraps unexpected modifier throws and keeps the cause", async () => {
        await assert.rejects(
            evalSource("value = boom()", {
                modifiers: {
                    boom() {
                        throw new Error("kaboom");
                    },
                },
            }),
            (error) => {
                assert.ok(error instanceof EvaluationError);
                assert.equal(error.code, ErrorCode.EVAL_MODIFIER_THREW);
                const cause = error.cause;
                assert.ok(cause instanceof Error);
                assert.equal(cause.message, "kaboom");
                assert.match(error.message, /Modifier `boom` threw during evaluation/);
                return true;
            },
        );
    });

    test("does not wrap errors raised through ctx.fail", async () => {
        await assert.rejects(
            evalSource("value = fail()", {
                modifiers: {
                    fail(_args, ctx) {
                        return ctx.fail(ErrorCode.EVAL_CUSTOM, { message: "custom failure" });
                    },
                },
            }),
            (error) => {
                assert.ok(error instanceof EvaluationError);
                assert.equal(error.code, ErrorCode.EVAL_CUSTOM);
                assert.match(error.message, /custom failure/);
                return true;
            },
        );
    });

    test("wraps file loader failures and keeps the cause", async () => {
        await assert.rejects(
            evalSource('@import "missing.bconf"', {
                filename: "/main.bconf",
                loadFile() {
                    throw new Error("disk failure");
                },
            }),
            (error) => {
                assert.ok(error instanceof EvaluationError);
                assert.equal(error.code, ErrorCode.EVAL_FILE_LOAD_FAILED);
                assert.equal(error.filename, "/main.bconf");
                const cause = error.cause;
                assert.ok(cause instanceof Error);
                assert.equal(cause.message, "disk failure");
                return true;
            },
        );
    });

    test("reports circular file evaluation with a chain", async () => {
        const files = {
            "/a.bconf": '@import "/b.bconf"',
            "/b.bconf": '@import "/a.bconf"',
        };

        await assert.rejects(
            evalSource('@import "/a.bconf"', {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            }),
            (error) => {
                assert.ok(error instanceof EvaluationError);
                assert.equal(error.code, ErrorCode.EVAL_CIRCULAR_FILE);
                assert.match(error.message, /a\.bconf.*b\.bconf.*a\.bconf/);
                return true;
            },
        );
    });

    test("ctx.fail accepts a plain message", async () => {
        await assert.rejects(
            evalSource("value = fail()", {
                modifiers: {
                    fail(_args, ctx) {
                        return ctx.fail("custom failure");
                    },
                },
            }),
            (error) => {
                assert.ok(error instanceof EvaluationError);
                assert.equal(error.code, ErrorCode.EVAL_CUSTOM);
                assert.match(error.message, /custom failure/);
                return true;
            },
        );
    });

    test("ctx.fail rethrows a supplied EvaluationError and adds the filename", async () => {
        const original = new EvaluationError(
            ErrorCode.EVAL_CUSTOM,
            { message: "original failure" },
            { loc: { offset: 0, row: 1, col: 1 } },
        );

        await assert.rejects(
            evalSource("value = fail()", {
                filename: "main.bconf",
                modifiers: {
                    fail(_args, ctx) {
                        return ctx.fail(original);
                    },
                },
            }),
            (error) => {
                assert.equal(error, original);
                assert.equal(error.filename, "main.bconf");
                assert.match(error.message, /original failure at main\.bconf:1:1/);
                return true;
            },
        );
    });
});
