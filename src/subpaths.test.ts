import { describe, expect, test } from "vitest";
import bconf, { BconfError as RootBconfError, type ResolvedValue } from "bconfjs";
import ast, {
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
    type ParseResult,
    type SourceLocation,
} from "bconfjs/diagnostics";
import {
    Evaluator,
    builtinDirectives,
    builtinModifiers,
    defaultFileLoader,
    evaluate,
    type EvaluatorOpts as EvalEvaluatorOpts,
    type FileLoader,
    type LoadedFile,
    type ResolvedValue as EvalResolvedValue,
} from "bconfjs/eval";
import {
    Char,
    Lexer,
    TokenTypes,
    tokenize,
    type LexerOpts,
    type TokenizeResult,
    type TokenType,
} from "bconfjs/lexer";
import { Parser, parse, type ParserOpts } from "bconfjs/parser";

const loc: SourceLocation = { offset: 0, row: 1, col: 1 };

describe("subpath exports", () => {
    test("ast exposes supporting types and builder functions", () => {
        const document: DocumentNode = createDocumentNode([], loc);
        expect(document.type).toBe("doc");
        expect(ast.document([], loc).type).toBe("doc");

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

    test("eval exposes the evaluator, builtins, and loaders", async () => {
        const document = parse("a = 1").document;
        const opts: EvalEvaluatorOpts = { filename: "test.bconf" };
        const value: EvalResolvedValue = await evaluate(document, opts);
        const loader: FileLoader = defaultFileLoader;
        const loaded: LoadedFile = { id: "test.bconf", source: "" };

        expect(value).toStrictEqual({ a: 1 });
        expect(await new Evaluator(opts).evaluate(document)).toStrictEqual({ a: 1 });
        expect(typeof builtinModifiers.trim).toBe("function");
        expect(typeof builtinDirectives.import).toBe("function");
        expect(typeof loader).toBe("function");
        expect(loaded.id).toBe("test.bconf");
    });

    test("lexer exposes the lexer, token types, and tokenize", () => {
        const opts: LexerOpts = { filename: "test.bconf" };
        const result: TokenizeResult = tokenize("a = 1", opts);
        const tokens = result.tokens;
        const tokenType: TokenType = TokenTypes.EOF;

        expect(tokens[0]?.type).toBe(TokenTypes.Identifier);
        expect(tokenType).toBe("EOF");
        expect(typeof Char.Space).toBe("number");
        expect(new Lexer("a", opts).nextToken().type).toBe(TokenTypes.Identifier);
    });

    test("parser exposes the parser and parse result", () => {
        const opts: ParserOpts = { recover: true };
        const result: ParseResult = parse("a = 1", opts);
        const parser = new Parser(tokenize("a = 1").tokens, opts);

        expect(result.document.type).toBe("doc");
        expect(result.diagnostics).toStrictEqual([]);
        expect(parser.parseDocument().type).toBe("doc");
        expect(parser.diagnostics).toStrictEqual([]);
    });

    test("root exports remain available alongside subpaths", async () => {
        const document = bconf.parse("a = 1", { filename: "test.bconf" });
        const value: ResolvedValue = await bconf.evaluate(document, { filename: "test.bconf" });

        expect(value).toStrictEqual({ a: 1 });
        expect(new RootBconfError("eval.internal", { message: "boom" }).code).toBe("eval.internal");
    });
});
