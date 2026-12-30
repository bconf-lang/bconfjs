import { describe, expect, test } from "vitest";
import { getRejection } from "../test/helpers.ts";
import bconf from "./index.js";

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
});
