import { describe, expect, test } from "vitest";
import { Parser } from "./parser.js";
import { parse } from "../../test/helpers.ts";
import type { DocumentNode } from "./ast.d.ts";

type EndPositionNode = { type: string; start: number; end?: number };

function parseWithEnds(source: string): DocumentNode {
    return new Parser(source, { recover: true, endPositions: true }).parse().document;
}

function nodeAt(root: unknown, path: (string | number)[]): EndPositionNode {
    let current: unknown = root;
    for (const step of path) {
        current = (current as Record<string, unknown>)[String(step)];
    }
    return current as EndPositionNode;
}

function rangeEnd(node: EndPositionNode): number {
    if (typeof node.end !== "number") {
        throw new Error("Expected the node to have an end offset");
    }
    return node.end;
}

function endPositionSlice(source: string, node: EndPositionNode): string {
    return source.slice(node.start, rangeEnd(node));
}

function isEndPositionNode(value: unknown): value is EndPositionNode {
    if (value === null || typeof value !== "object") {
        return false;
    }

    const candidate = value as { type?: unknown; start?: unknown };
    return typeof candidate.type === "string" && typeof candidate.start === "number";
}

function structuralChildren(node: Record<string, unknown>): EndPositionNode[] {
    const children: EndPositionNode[] = [];
    for (const [key, value] of Object.entries(node)) {
        if (key === "start" || key === "end") {
            continue;
        }

        if (Array.isArray(value)) {
            for (const item of value) {
                if (isEndPositionNode(item)) {
                    children.push(item);
                }
            }
            continue;
        }

        if (isEndPositionNode(value)) {
            children.push(value);
        }
    }
    return children;
}

function assertEndPositionRanges(source: string, document: DocumentNode): void {
    const visit = (value: unknown): void => {
        if (Array.isArray(value)) {
            for (const item of value) {
                visit(item);
            }
            return;
        }

        if (value === null || typeof value !== "object") {
            return;
        }

        if (isEndPositionNode(value)) {
            const end = rangeEnd(value);
            expect(value.start).toBeLessThanOrEqual(end);
            expect(end).toBeLessThanOrEqual(source.length);

            const children = structuralChildren(value);
            for (const child of children) {
                expect(child.start).toBeGreaterThanOrEqual(value.start);
                expect(rangeEnd(child)).toBeLessThanOrEqual(end);
            }

            for (let position = 1; position < children.length; position++) {
                const previous = children[position - 1];
                const current = children[position];
                if (previous === undefined || current === undefined) {
                    throw new Error("Expected two sibling nodes");
                }

                const previousEnd = rangeEnd(previous);
                const currentEnd = rangeEnd(current);
                const ordered =
                    previousEnd <= current.start ||
                    (previous.start === current.start && previousEnd === currentEnd);
                expect(ordered).toBe(true);
            }
        }

        for (const [key, child] of Object.entries(value)) {
            if (key !== "start" && key !== "end") {
                visit(child);
            }
        }
    };

    visit(document);
}

describe("End positions", () => {
    type EndCase = {
        name: string;
        source: string;
        path: (string | number)[];
        expected: string;
    };

    const endCases: EndCase[] = [
        { name: "document", source: "a = 1\n", path: [], expected: "a = 1\n" },
        { name: "empty document", source: "", path: [], expected: "" },
        { name: "key-value", source: "a = 1 // tail\n", path: ["body", 0], expected: "a = 1" },
        { name: "key path", source: "a = 1 // tail\n", path: ["body", 0, "path"], expected: "a" },
        {
            name: "identifier",
            source: "a = 1 // tail\n",
            path: ["body", 0, "path", "segments", 0],
            expected: "a",
        },
        { name: "integer", source: "a = 1 // tail\n", path: ["body", 0, "value"], expected: "1" },
        { name: "shorthand key-value", source: "debug", path: ["body", 0], expected: "debug" },
        {
            name: "shorthand key path",
            source: "debug",
            path: ["body", 0, "path"],
            expected: "debug",
        },
        { name: "standalone dotted key", source: "a.b", path: ["body", 0], expected: "a.b" },
        { name: "standalone variable key", source: "$a", path: ["body", 0], expected: "$a" },
        { name: "standalone quoted key", source: '"a"', path: ["body", 0], expected: '"a"' },
        { name: "explicit block", source: "c = { }", path: ["body", 0], expected: "c = { }" },
        {
            name: "quoted key",
            source: '"a b" = 1',
            path: ["body", 0, "path", "segments", 0],
            expected: '"a b"',
        },
        {
            name: "key path with index",
            source: "a.b[0] = 1",
            path: ["body", 0, "path"],
            expected: "a.b[0]",
        },
        { name: "string", source: 'a = "hi"', path: ["body", 0, "value"], expected: '"hi"' },
        {
            name: "text chunk",
            source: 'a = "hi"',
            path: ["body", 0, "value", "chunks", 0],
            expected: "hi",
        },
        {
            name: "escape sequence chunk",
            source: String.raw`a = "\n"`,
            path: ["body", 0, "value", "chunks", 0],
            expected: String.raw`\n`,
        },
        {
            name: "embedded value chunk",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0],
            expected: "${$name}",
        },
        {
            name: "variable",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0, "value"],
            expected: "$name",
        },
        {
            name: "variable key component",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0, "value", "segments", 0],
            expected: "$name",
        },
        {
            name: "multi-line string with CRLF",
            source: 'a = """x\r\ny"""',
            path: ["body", 0, "value"],
            expected: '"""x\r\ny"""',
        },
        {
            name: "text chunk with CRLF",
            source: 'a = """x\r\ny"""',
            path: ["body", 0, "value", "chunks", 0],
            expected: "x\r\ny",
        },
        {
            name: "indented multi-line string",
            source: 'a = """\n    hello\n    world\n    """',
            path: ["body", 0, "value"],
            expected: '"""\n    hello\n    world\n    """',
        },
        {
            name: "first text chunk of an indented multi-line string",
            source: 'a = """\n    hello\n    world\n    """',
            path: ["body", 0, "value", "chunks", 0],
            expected: "hello\n",
        },
        {
            name: "second text chunk of an indented multi-line string",
            source: 'a = """\n    hello\n    world\n    """',
            path: ["body", 0, "value", "chunks", 1],
            expected: "world\n",
        },
        {
            name: "raw string",
            source: "a = 'hi'",
            path: ["body", 0, "value"],
            expected: "'hi'",
        },
        {
            name: "raw string text chunk",
            source: "a = 'hi'",
            path: ["body", 0, "value", "chunks", 0],
            expected: "hi",
        },
        { name: "array", source: "a = [1, 2]", path: ["body", 0, "value"], expected: "[1, 2]" },
        {
            name: "array with comment",
            source: "a = [1, // one\n 2]",
            path: ["body", 0, "value"],
            expected: "[1, // one\n 2]",
        },
        {
            name: "block",
            source: "a = { b = 1 }",
            path: ["body", 0, "value"],
            expected: "{ b = 1 }",
        },
        {
            name: "block with comment",
            source: "a = {\n // c\n}",
            path: ["body", 0, "value"],
            expected: "{\n // c\n}",
        },
        {
            name: "modifier",
            source: "a = trim(1, 2)",
            path: ["body", 0, "value"],
            expected: "trim(1, 2)",
        },
        {
            name: "resolver",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value"],
            expected: "(true => 1 | 2)",
        },
        {
            name: "conditional resolver branch",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value", "branches", 0],
            expected: "true => 1",
        },
        {
            name: "unconditional resolver branch",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value", "branches", 1],
            expected: "2",
        },
        {
            name: "index key component",
            source: "a[0] = 1",
            path: ["body", 0, "path", "segments", 1],
            expected: "[0]",
        },
        {
            name: "index key component with comment",
            source: "a[0 // c\n] = 1",
            path: ["body", 0, "path", "segments", 1],
            expected: "[0 // c\n]",
        },
        {
            name: "float across tokens",
            source: "a = 1.5e3",
            path: ["body", 0, "value"],
            expected: "1.5e3",
        },
        { name: "boolean", source: "a = true", path: ["body", 0, "value"], expected: "true" },
        { name: "null", source: "a = null", path: ["body", 0, "value"], expected: "null" },
        { name: "directive", source: "@noop", path: ["body", 0], expected: "@noop" },
        {
            name: "directive with arguments",
            source: '@allow "a" "b"',
            path: ["body", 0],
            expected: '@allow "a" "b"',
        },
        {
            name: "directive with words",
            source: "@run docker run -p 8080:80 nginx:latest",
            path: ["body", 0],
            expected: "@run docker run -p 8080:80 nginx:latest",
        },
        {
            name: "word directive argument",
            source: "@run docker run",
            path: ["body", 0, "args", 0],
            expected: "docker",
        },
        {
            name: "float-like word directive argument",
            source: "@run git tag 1.10",
            path: ["body", 0, "args", 2],
            expected: "1.10",
        },
        { name: "nested directive", source: "@a 1 @b 2", path: ["body", 0], expected: "@a 1 @b 2" },
        {
            name: "nested directive node",
            source: "@a 1 @b 2",
            path: ["body", 0, "args", 1],
            expected: "@b 2",
        },
        {
            name: "spread",
            source: "a = [...$items]",
            path: ["body", 0, "value", "values", 0],
            expected: "...$items",
        },
        {
            name: "spread source",
            source: "a = [...$items]",
            path: ["body", 0, "value", "values", 0, "source"],
            expected: "$items",
        },
        {
            name: "zero-width bad expression",
            source: "value = ",
            path: ["body", 0, "value"],
            expected: "",
        },
        { name: "bad statement", source: "= 1\n", path: ["body", 0], expected: "= 1" },
        {
            name: "bad array item",
            source: "value = [1, =, 2]",
            path: ["body", 0, "value", "values", 1],
            expected: "=",
        },
        {
            name: "bad node stops before trivia",
            source: "value = = 1 // c\n",
            path: ["body", 0, "value"],
            expected: "= 1",
        },
        {
            name: "document footer",
            source: "a = 1\n// footer\n",
            path: [],
            expected: "a = 1\n// footer\n",
        },
    ];

    test.each(endCases)("$name", (testCase) => {
        const document = parseWithEnds(testCase.source);
        expect(endPositionSlice(testCase.source, nodeAt(document, testCase.path))).toBe(
            testCase.expected,
        );
    });

    test.each([
        'a = 1\nb = "two"\n',
        'server = {\n host = "localhost" // inline\n port = 8080\n nested = { enabled }\n}\n',
        'value = [1, "two", true, null, [3]]',
        'value = trim(lower(" X "), 2)',
        'value = (true => "yes" | eq($env, "prod") => 443 | 8080)',
        "value = { ...$base, ...{ a = 1 } }",
        "@import [1, 2] { $host }\nnext = 1\n",
        "@run docker run -p 8080:80 nginx:latest\n@fetch https://example.com/a?b=1#top\n",
        'value = "Hello, ${$name} ${trim(" x ")} ${(true => "a" | "b")}"',
        'value = """line one\r\nline two ${$x}"""',
        'value = """\n    line one ${$x}\n    line two\n    """',
        "value = '''\n    raw line\n    '''",
        'foo[0].bar["key"] = $config.hosts[1].name',
        String.raw`value = "\n\u0041"`,
        "// lead\nvalue = 1 // tail\n// footer\n",
        "value = ",
        "= 1\n",
        "value = [1, =, 2]",
        "value = { a = 1",
        "value = trim(1 2)",
        "@f foo$bar\nnext = 1\n",
        "value = (true => 1",
        'value = "unterminated',
        "value[abc] = 1",
        'value = "${$x"',
        "a = 1 b = 2",
        "// first\x7Fsecond\nkey = 1\n",
        "value = [1,,2]",
        "value = { = 1 }",
        'value = (1 => "a" | "b")',
        "value[0 // comment",
        "a = [1, 2",
        "a = [1, 2\nb = 3\nc = 4",
        "a = [1,\nb = 2",
        "a = [1 2, 3]",
        "a = f(1, 2\nb = 3",
        "a = (true => 1 | $x\nb = 3",
        "a = f([1, 2)\nb = 3",
        "s = {\n a = [1, 2\n}\nb = 3",
        's = {\n host = "x"\n port = 1',
        "a = [{ b = 1 ]\nc = 2",
        "foo[0 = 1\nb = 2",
        "@use [1, 2\nb = 3",
        'a = "${f(1}"',
        "a = [1, // one\n// two\n2",
        "a = [1, 2 = // note\nb = 3",
    ])("every child range is inside its parent and siblings do not overlap for %j", (source) => {
        assertEndPositionRanges(source, parseWithEnds(source));
    });

    test.each([
        'a = 1\nb = "two"\n',
        'server = {\n host = "localhost" // inline\n port = 8080\n nested = { enabled }\n}\n',
        'value = [1, "two", true, null, [3]]',
        'value = trim(lower(" X "), 2)',
        'value = (true => "yes" | eq($env, "prod") => 443 | 8080)',
        "value = { ...$base\n ...{ a = 1 }\n }",
        "@import [1, 2] { $host }\nnext = 1\n",
        'value = "Hello, ${$name}"',
        "a[0] = 1",
    ])("leaves every node without an end property when the option is off for %j", (source) => {
        const visit = (value: unknown): void => {
            if (Array.isArray(value)) {
                for (const item of value) {
                    visit(item);
                }
                return;
            }

            if (value === null || typeof value !== "object") {
                return;
            }

            expect(Object.hasOwn(value, "end")).toBe(false);
            for (const child of Object.values(value as Record<string, unknown>)) {
                visit(child);
            }
        };

        visit(parse(source));
    });
});
