import { describe, expect, test } from "vitest";
import { LineIndex } from "./lines.js";

describe("LineIndex", () => {
    test("maps offsets on LF lines", () => {
        const index = new LineIndex("ab\ncd");

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 2 });
        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 3 });
        expect(index.locationAt(3)).toStrictEqual({ offset: 3, row: 2, col: 1 });
        expect(index.locationAt(5)).toStrictEqual({ offset: 5, row: 2, col: 3 });
    });

    test("treats CRLF as one line break", () => {
        const index = new LineIndex("a\r\nb");

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 2 });
        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 3 });
        expect(index.locationAt(3)).toStrictEqual({ offset: 3, row: 2, col: 1 });
    });

    test("does not end a line on a lone carriage return", () => {
        const index = new LineIndex("a\rb");

        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 2 });
        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 3 });
    });

    test("does not count a leading byte order mark in the first column", () => {
        const index = new LineIndex("\uFEFFa = 1");

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 1 });
        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 2 });
    });

    test("counts an astral character as one column", () => {
        const index = new LineIndex("😀x\nb");

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 2 });
        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 2 });
        expect(index.locationAt(3)).toStrictEqual({ offset: 3, row: 1, col: 3 });
        expect(index.locationAt(4)).toStrictEqual({ offset: 4, row: 2, col: 1 });
    });

    test("handles an empty source", () => {
        const index = new LineIndex("");

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(4)).toStrictEqual({ offset: 4, row: 1, col: 1 });
    });

    test("keeps the offset at and past the end of the source", () => {
        const index = new LineIndex("ab");

        expect(index.locationAt(2)).toStrictEqual({ offset: 2, row: 1, col: 3 });
        expect(index.locationAt(9)).toStrictEqual({ offset: 9, row: 1, col: 3 });
        expect(index.locationAt(-3)).toStrictEqual({ offset: -3, row: 1, col: 1 });
    });

    test("supports lookups that move backwards", () => {
        const index = new LineIndex("a\nb\nc");

        expect(index.locationAt(4)).toStrictEqual({ offset: 4, row: 3, col: 1 });
        expect(index.locationAt(1)).toStrictEqual({ offset: 1, row: 1, col: 2 });
        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
    });

    test("supports lookups in any order on one long line", () => {
        const index = new LineIndex("x".repeat(1000));

        expect(index.locationAt(0)).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(index.locationAt(500)).toStrictEqual({ offset: 500, row: 1, col: 501 });
        expect(index.locationAt(1000)).toStrictEqual({ offset: 1000, row: 1, col: 1001 });
        expect(index.locationAt(250)).toStrictEqual({ offset: 250, row: 1, col: 251 });
    });
});
