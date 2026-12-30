import { describe, expect, test } from "vitest";
import { getRejection } from "../test/helpers.ts";
import bconf from "./index.js";

// Loads one file that imports itself and one that is not UTF-8.
const loadFile = (specifier: string): { id: string; source: string | Uint8Array } => {
    switch (specifier) {
        case "./self.bconf":
            return { id: specifier, source: '@import "./self.bconf"' };
        case "./bad.bconf":
            return { id: specifier, source: Uint8Array.of(0xff) };
        default:
            throw new Error("no such file");
    }
};

// The exact text of messages. Other tests check when an error is reported, and where.
describe("messages", () => {
    test.each([
        ["a = {...1}", "Expected a value, found `1`"],
        ["debug = True", "Expected a value, found identifier `True`"],
        ['tags = ["a"; "b"]', "Expected `,` or `]`, found `;`"],
        ["a = 1 + 2", "Expected a newline or `;`, found identifier `+`"],
        ['a = 1 "x"', "Expected a newline or `;`, found `string`"],
        ["= 1", "Expected a statement, found `=`"],
        ["a[x] = 1", "Expected an array index, found identifier `x`"],
        ['a = "${1 2}"', "Expected `}`, found `2`"],
        ['a = ("s" => 1 | 2)', "Expected `boolean`, found `string`"],
        ["@bconf{}", "Unexpected `{` in a directive"],
        ['@x a"b"', 'Unexpected `"` in a word'],
        ['a = "\\q"', "Invalid escape sequence `\\q`"],
        ['a = "\\u12"', "Invalid escape sequence `\\u12`"],
        ['a = "\\\n"', "Invalid escape sequence `\\`"],
        ["a = 1e999", "Number `1e999` is out of range"],
    ])("syntax: %s", async (source, reason) => {
        expect((await getRejection(bconf.parse(source))).reason).toBe(reason);
    });

    test.each([
        ["a = len(1)", "Expected `string | array`, found `1`"],
        ["a = trim()", "Expected 1 or 2 arguments, found 0"],
        ['a = int("x")', 'Cannot convert `"x"` to `int`'],
        ["a = bool([1])", "Cannot convert `array` to `boolean`"],
        ['a = trim("a", "all")', 'Expected `"start" | "end" | "both"`, found `"all"`'],
        ['a = ref("b..c")', "Invalid key path `b..c`"],
        ["$n = 1; a = $n.b", "Cannot read key `b` of `int`"],
        ["$a = [1]; b = $a[4]", "Undefined item `4`: the array has 1 item"],
        ['$b = "x"; a = [...$b]', 'Expected `array`, found `"x"`'],
        ['$b = "x"; a = ($b => 1)', 'Expected `boolean`, found `"x"`'],
        ['@bconf { version = "9" }', 'Expected `"0.7" | "0.7.0" | "0.7.1"`, found `"9"`'],
        ['@bconf { versoin = "0.7" }', "Unknown option `versoin`"],
        [
            '...@import "ftp://x/y"',
            "Cannot import `ftp://x/y`: only paths and `file:`, `http:` and `https:` URLs can be imported",
        ],
        ['...@import "./none.bconf"', "Cannot load `./none.bconf`: no such file"],
        ['...@import "./bad.bconf"', "File `./bad.bconf` is not valid UTF-8"],
        ['...@import "./self.bconf"', "Circular import: `./self.bconf` -> `./self.bconf`"],
        ["@type int", "The result of `@type` is not used"],
    ])("evaluation: %s", async (source, reason) => {
        expect((await getRejection(bconf.parse(source, { loadFile }))).reason).toBe(reason);
    });
});
