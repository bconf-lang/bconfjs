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

    test.each([
        [
            '@schema { a = @type { b = @type int } }\na = { b = "x" }',
            'Expected `int` for `a.b`, found `"x"`',
        ],
        ["@schema { a = @type { b = @type int } }\na = {}", "Missing key `a.b` of type `int`"],
        ["@schema { a = @type int } : { strict }\na = 1; b = 2", "Unknown key `b`"],
        ['@schema { a = @type ("x" | "y") }\na = "z"', 'Expected `"x" | "y"` for `a`, found `"z"`'],
        [
            "@schema { a = @type (@type int | null) }\na = true",
            "Expected `int | null` for `a`, found `true`",
        ],
        [
            '@schema { a = @type string : { min = 2 } }\na = "x"',
            "Expected at least 2 characters for `a`, found 1",
        ],
        [
            "@schema { a = @type int : { min = 2; max = 5 } }\na = 1",
            "Expected a number from 2 to 5 for `a`, found `1`",
        ],
        [
            "@schema { a = @type array : { min = 2 } }\na = [1]",
            "Expected at least 2 items for `a`, found 1",
        ],
        ["@schema { a = @type array : { unique } }\na = [1, 1]", "Duplicate item `1` in `a`"],
        ["@schema { a = @type void }\na = 1", "Expected `void` for `a`, found `1`"],
        [
            '@schema { a = @type string : { values = [] } }\na = "c"',
            'Expected nothing for `a`, found `"c"`',
        ],
        [
            "@schema { a = @type float : { values = [1.0, 2.0] } }\na = 3.0",
            "Expected `1.0 | 2.0` for `a`, found `3.0`",
        ],
        ["a = @type { @foo }", "Expected a key with a type, found directive `@foo`"],
        ["a = @type", "Expected a type, found nothing"],
        ["a = @type integer", "Unknown type `integer`"],
        ["a = @type int 1", "Expected `:` or `::` after the type, found `1`"],
        ["a = @type int : foo", "Expected a block of details, found word `foo`"],
        ["a = @type int : { mni = 1 }", "Unknown detail `mni` of `int`"],
        ["a = @type int :: int", "`int` cannot have contents"],
        ['a = @type int : { min = "x" }', 'Expected `number | null` for `min`, found `"x"`'],
        ["a = @type int : { min = 5; max = 1 }", "Expected at most `max` (1) for `min`, found `5`"],
        ['a = @type int : { values = ["x"] }', 'Expected `int` for `values[0]`, found `"x"`'],
        ['a = @type int : { default = "x" }', 'Expected `int` for `default`, found `"x"`'],
        [
            "a = @type [@type int] : { max = 0 }",
            "Expected at least the number of items (1) for `max`, found `0`",
        ],
        ["a = @type (true => 1 | 2)", "A union branch cannot have a condition"],
        [
            "$a = @type [] :: int; a = @type [...$a, 1]",
            "Nothing can follow a spread of a type with contents",
        ],
        ["a = @type { ...@type array }", "Expected a type of kind `block`, found `array`"],
        ["a = @type { b.c = 1 }", "Expected a key with a type, found a key path"],
        ['a = @type { "x-${@type string}" ?= 1 }', "Expected `=`, found `?=`"],
        ['a = @type { "x-${@type int}" = 1 }', "A type in a key must only match strings"],
        ["@schema @type self", "`self` can only be used inside a block type"],
        [
            '$t = { kind = "integer" }; a = @type $t',
            'Expected a kind of type for `kind`, found `"integer"`',
        ],
        ['$t = { kind = "int"; x = 1 }; a = @type $t', "Unknown key `x`"],
        [
            '$t = { kind = "union"; types = [1] }; a = @type $t',
            "Expected a type for `types[0]`, found `1`",
        ],
        [
            '$t = { kind = "block"; keys = { x = { kind = "int" } }; optional = ["x", "x"] }; a = @type $t',
            'Duplicate item `"x"` in `optional`',
        ],
    ])("types: %s", async (source, reason) => {
        expect((await getRejection(bconf.parse(source, { loadFile }))).reason).toBe(reason);
    });
});
