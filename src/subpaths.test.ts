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
    type Diagnostic,
    type ErrorCode,
    type SourceLocation,
} from "bconfjs/diagnostics";
import {
    Evaluator,
    defaultFileLoader,
    type DirectiveContext,
    type EvaluatorOpts,
    type FileLoader,
    type FunctionContext,
    type LoadedFile,
    type ModifierContext,
} from "bconfjs/eval";
import {
    Lexer,
    TokenTypes,
    type LexerOpts,
    type Token,
    type TokenizeResult,
    type TokenType,
} from "bconfjs/lexer";
import { Parser, type ParserOpts } from "bconfjs/parser";

const start = 0;
const errorLoc: SourceLocation = { offset: 0, row: 1, col: 1 };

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
            "LineIndex",
        ]);
        expect(Object.keys(await import("bconfjs/eval"))).toStrictEqual([
            "Evaluator",
            "defaultFileLoader",
        ]);
        expect(Object.keys(await import("bconfjs/lexer"))).toStrictEqual(["Lexer", "TokenTypes"]);
        expect(Object.keys(await import("bconfjs/parser"))).toStrictEqual(["Parser"]);
    });

    test("ast exposes supporting types and builder functions", () => {
        const document: DocumentNode = createDocumentNode([], "", start);
        expect(document.type).toBe("doc");

        const path = createKeyPathNode([createIdentifierNode("a", start)], start);
        const value = createIntLiteralNode(1, start);
        const statement = createKeyValueNode(path, "=", value, start);
        expect(statement.type).toBe("keyValue");
    });

    test("diagnostics exposes errors, codes, and diagnostic helpers", () => {
        const code: ErrorCode = "syntax.unexpected-character";
        const error = new BconfError(code, { character: "x" }, { loc: errorLoc });
        const diagnostic: Diagnostic = error.toDiagnostic();

        expect(diagnostic.code).toBe(code);
        expect(diagnostic.params).toStrictEqual({ character: "x" });
        expect(error).toBeInstanceOf(BconfError);
    });

    test("lexer exposes the class, token types, and diagnostics", () => {
        const opts: LexerOpts = { recover: true, filename: "test.bconf" };
        const lexer = new Lexer("a = 1", opts);
        const first: Token = lexer.nextToken();
        const result: TokenizeResult = lexer.tokenize();
        const tokenType: TokenType = TokenTypes.EOF;

        expect(first.type).toBe(TokenTypes.Identifier);
        expect(result.tokens.map((token) => token.type)).toStrictEqual([
            TokenTypes.AssignOp,
            TokenTypes.Integer,
            TokenTypes.EOF,
        ]);
        expect(result.diagnostics).toStrictEqual([]);
        expect(lexer.diagnostics).toStrictEqual([]);
        expect(tokenType).toBe("EOF");
    });

    test("lexer collects diagnostics when recovering", () => {
        const opts: LexerOpts = { recover: true, filename: "test.bconf" };
        const lexer = new Lexer("value = $", opts);
        const diagnostics: Diagnostic[] = lexer.tokenize().diagnostics;

        expect(diagnostics.length).toBe(1);
        expect(diagnostics[0]?.code).toBe("syntax.missing-name");
        expect(diagnostics[0]?.filename).toBe("test.bconf");
    });

    test("parser exposes the class and its options", () => {
        const opts: ParserOpts = { recover: true, filename: "test.bconf" };
        new Lexer("value = ", opts).tokenize();
        const parser = new Parser("value = ", opts);
        const result = parser.parse();
        const document: DocumentNode = result.document;

        expect(document.type).toBe("doc");
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.expected-value");
        expect(result.diagnostics[0]?.filename).toBe("test.bconf");
    });

    test("eval exposes the evaluator, built-in tables, and the default loader", async () => {
        const document = createDocumentNode(
            [
                createKeyValueNode(
                    createKeyPathNode([createIdentifierNode("a", start)], start),
                    "=",
                    createIntLiteralNode(1, start),
                    start,
                ),
            ],
            "",
            start,
        );
        const opts: EvaluatorOpts = { filename: "test.bconf" };
        const evaluator = new Evaluator(opts);
        const { result: value, exports } = await evaluator.evaluate(document);

        expect(value).toStrictEqual({ a: 1 });
        expect(exports.size).toBe(0);

        const loader: FileLoader = defaultFileLoader;
        const loaded: LoadedFile = { id: "test.bconf", source: "" };

        expect(typeof loader).toBe("function");
        expect(loaded.id).toBe("test.bconf");
    });

    test("root exports remain available alongside subpaths", async () => {
        const document = bconf.parse("a = 1", { filename: "test.bconf" });
        const value: ResolvedValue = await bconf.evaluate(document, { filename: "test.bconf" });
        const modifiers: Record<string, ModifierFn> = {
            one: (args, ctx: ModifierContext) => {
                const shared: FunctionContext = ctx;
                return args.length + (shared.loc.col > 0 ? 1 : 0);
            },
        };
        const directives: Record<string, DirectiveFn> = {
            skip: (_args, _ctx: DirectiveContext) => undefined,
        };
        const custom = bconf.parse("@skip\na = one()");

        expect(value).toStrictEqual({ a: 1 });
        expect(await bconf.evaluate(custom, { modifiers, directives })).toStrictEqual({ a: 1 });
        expect(new RootBconfError("eval.internal", { message: "boom" }).code).toBe("eval.internal");
    });
});
