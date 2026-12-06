import assert from "node:assert/strict";
import { describe, test } from "node:test";
import bconf, {
    ErrorCode as RootErrorCode,
    ParseError,
    type EvaluatorOpts,
    type ParseOptions,
    type ResolvedValue,
} from "bconfjs";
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
    ErrorCode,
    EvaluationError,
    LexError,
    ParseError as DiagnosticsParseError,
    formatDiagnostic,
    type Diagnostic,
    type ErrorCodeValue,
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
    type Token,
    type TokenType,
} from "bconfjs/lexer";
import { Parser, parse, type ParserOpts } from "bconfjs/parser";

const loc: SourceLocation = { offset: 0, row: 1, col: 1 };

describe("subpath exports", () => {
    test("ast exposes supporting types and builder functions", () => {
        const document: DocumentNode = createDocumentNode([], loc);
        assert.equal(document.type, "doc");
        assert.equal(ast.document([], loc).type, "doc");

        const path = createKeyPathNode([createIdentifierNode("a", loc)], loc);
        const value = createIntLiteralNode(1, loc);
        const statement = createKeyValueNode(path, "=", value, loc);
        assert.equal(statement.type, "keyValue");
    });

    test("diagnostics exposes errors, codes, and diagnostic helpers", () => {
        const code: ErrorCodeValue = ErrorCode.LEX_UNEXPECTED_CHARACTER;
        const error = new BconfError(code, { literal: "x" }, { loc });
        const diagnostic: Diagnostic = error.toDiagnostic();

        assert.equal(diagnostic.code, code);
        assert.equal(typeof formatDiagnostic(diagnostic, "x"), "string");
        assert.equal(typeof LexError, "function");
        assert.equal(typeof DiagnosticsParseError, "function");
        assert.equal(typeof EvaluationError, "function");
    });

    test("eval exposes the evaluator, builtins, and loaders", async () => {
        const document = parse("a = 1").document;
        const opts: EvalEvaluatorOpts = { filename: "test.bconf" };
        const value: EvalResolvedValue = await evaluate(document, opts);
        const loader: FileLoader = defaultFileLoader;
        const loaded: LoadedFile = { id: "test.bconf", source: "" };

        assert.deepEqual(value, { a: 1 });
        assert.deepEqual(await new Evaluator(opts).evaluate(document), { a: 1 });
        assert.equal(typeof builtinModifiers.trim, "function");
        assert.equal(typeof builtinDirectives.import, "function");
        assert.equal(typeof loader, "function");
        assert.equal(loaded.id, "test.bconf");
    });

    test("lexer exposes the lexer, token types, and tokenize", () => {
        const opts: LexerOpts = { filename: "test.bconf" };
        const tokens: Token[] = tokenize("a = 1", opts);
        const tokenType: TokenType = TokenTypes.EOF;

        assert.equal(tokens[0]?.type, TokenTypes.Identifier);
        assert.equal(tokenType, "EOF");
        assert.equal(typeof Char.Space, "number");
        assert.equal(new Lexer("a", opts).nextToken().type, TokenTypes.Identifier);
    });

    test("parser exposes the parser and parse result", () => {
        const opts: ParserOpts = { recover: true };
        const result: ParseResult = parse("a = 1", opts);
        const parser = new Parser(tokenize("a = 1"), opts);

        assert.equal(result.document.type, "doc");
        assert.equal(result.diagsTruncated, false);
        assert.deepEqual(result.diagnostics, []);
        assert.equal(parser.parseDocument().type, "doc");
        assert.deepEqual(parser.diagnostics, []);
    });

    test("root exports remain available alongside subpaths", async () => {
        const parseOpts: ParseOptions = { filename: "test.bconf" };
        const opts: EvaluatorOpts = { filename: "test.bconf" };
        const document = bconf.parse("a = 1", parseOpts);
        const value: ResolvedValue = await bconf.evaluate(document, opts);

        assert.deepEqual(value, { a: 1 });
        assert.equal(RootErrorCode.EVAL_INTERNAL, "eval.internal");
        assert.equal(typeof ParseError, "function");
    });
});
