import { describe, expect, test } from "vitest";
import bconf, {
    BconfError as RootBconfError,
    type DirectiveFn,
    type ModifierFn,
    type ResolvedValue,
} from "bconfjs";
import {
    createDocumentNode,
    createIdentifierNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    type DocumentNode,
} from "bconfjs/ast";
import {
    BconfError,
    formatDiagnostic,
    type Diagnostic,
    type ErrorCode,
    type SourceLocation,
} from "bconfjs/diagnostics";
import {
    defaultFileLoader,
    evaluate,
    load,
    type EvaluationResult,
    type EvaluatorOpts,
    type FileLoader,
    type LoadedFile,
    type ResolvedValue as EvalResolvedValue,
} from "bconfjs/eval";
import { TokenTypes, tokenize, type TokenizeOpts, type TokenizeResult } from "bconfjs/lexer";
import { parse, type ParserOpts, type ParseResult } from "bconfjs/parser";

const loc: SourceLocation = { offset: 0, row: 1, col: 1 };

describe("subpath exports", () => {
    test("entrypoints expose exactly their public runtime exports", async () => {
        expect(Object.keys(await import("bconfjs"))).toStrictEqual(["BconfError", "default"]);
        expect(Object.keys(await import("bconfjs/ast"))).toStrictEqual([
            "createArrayLiteralNode",
            "createBadExpression",
            "createBadStatement",
            "createBlockLiteralNode",
            "createBooleanLiteralNode",
            "createCommentNode",
            "createDirectiveNode",
            "createDocumentNode",
            "createEmbeddedValueChunk",
            "createEscapeSequenceChunk",
            "createFloatLiteralNode",
            "createIdentifierNode",
            "createIndexKeyComponent",
            "createIntLiteralNode",
            "createKeyPathNode",
            "createKeyValueNode",
            "createModifierNode",
            "createNullLiteralNode",
            "createResolverBranchNode",
            "createResolverNode",
            "createSpreadNode",
            "createStringLiteralNode",
            "createTextChunk",
            "createVariableKeyComponent",
            "createVariablePathNode",
        ]);
        expect(Object.keys(await import("bconfjs/diagnostics"))).toStrictEqual([
            "BconfError",
            "formatDiagnostic",
        ]);
        expect(Object.keys(await import("bconfjs/eval"))).toStrictEqual([
            "defaultFileLoader",
            "evaluate",
            "load",
        ]);
        expect(Object.keys(await import("bconfjs/lexer"))).toStrictEqual([
            "TokenTypes",
            "tokenize",
        ]);
        expect(Object.keys(await import("bconfjs/parser"))).toStrictEqual(["parse"]);
    });

    test("ast exposes supporting types and builder functions", () => {
        const document: DocumentNode = createDocumentNode([], loc);
        expect(document.type).toBe("doc");

        const path = createKeyPathNode([createIdentifierNode("a", loc)], loc);
        const value = createIntLiteralNode(1, loc);
        const statement = createKeyValueNode(path, "=", value, loc);
        expect(statement.type).toBe("keyValue");
    });

    test("diagnostics exposes errors, codes, and diagnostic helpers", () => {
        const code: ErrorCode = "syntax.unexpected-character";
        const error = new BconfError(code, { character: "x" }, { loc });
        const diagnostic: Diagnostic = error.toDiagnostic();

        expect(diagnostic.code).toBe(code);
        expect(diagnostic.params).toStrictEqual({ character: "x" });
        expect(typeof formatDiagnostic(diagnostic, "x")).toBe("string");
        expect(error).toBeInstanceOf(BconfError);
    });

    test("eval exposes evaluate, load, and the default loader", async () => {
        const document = parse("a = 1").document;
        const opts: EvaluatorOpts = { filename: "test.bconf" };
        const result: EvaluationResult = await evaluate(document, opts);
        const value: EvalResolvedValue = result.value;
        const loader: FileLoader = defaultFileLoader;
        const loaded: LoadedFile = { id: "test.bconf", source: "" };

        expect(value).toStrictEqual({ a: 1 });
        expect(result.exports.size).toBe(0);
        expect((await load("test.bconf", { loadFile: () => loaded })).value).toStrictEqual({});
        expect(typeof loader).toBe("function");
    });

    test("lexer exposes token types and tokenize", () => {
        const opts: TokenizeOpts = { filename: "test.bconf" };
        const result: TokenizeResult = tokenize("a = 1", opts);

        expect(result.tokens[0]?.type).toBe(TokenTypes.Identifier);
        expect(TokenTypes.EOF).toBe("EOF");
        expect(result.diagnostics).toStrictEqual([]);
    });

    test("parser exposes a recovering parse", () => {
        const opts: ParserOpts = { filename: "test.bconf" };
        const result: ParseResult = parse("a = 1", opts);

        expect(result.document.type).toBe("doc");
        expect(result.diagnostics).toStrictEqual([]);
        expect(parse("value = ").diagnostics).toHaveLength(1);
    });

    test("root exports remain available alongside subpaths", async () => {
        const document = bconf.parse("a = 1", { filename: "test.bconf" });
        const value: ResolvedValue = await bconf.evaluate(document, { filename: "test.bconf" });
        const modifiers: Record<string, ModifierFn> = {
            one: (_args, ctx) => createIntLiteralNode(1, ctx.loc),
        };
        const directives: Record<string, DirectiveFn> = { skip: () => undefined };
        const custom = bconf.parse("@skip\na = one()");

        expect(value).toStrictEqual({ a: 1 });
        expect(await bconf.evaluate(custom, { modifiers, directives })).toStrictEqual({ a: 1 });
        expect(new RootBconfError("eval.internal", { message: "boom" }).code).toBe("eval.internal");
    });
});
