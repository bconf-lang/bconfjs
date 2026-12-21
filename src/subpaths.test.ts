import { describe, expect, test } from "vitest";
import bconf, {
    BconfError as RootBconfError,
    type DirectiveDefinition,
    type DirectiveFn,
    type ModifierFn,
    type ResolvedValue,
} from "bconfjs";
import {
    BconfError,
    type Diagnostic,
    type ErrorCode,
    type SourceLocation,
} from "bconfjs/diagnostics";
import {
    ArrayValue,
    BlockValue,
    Evaluator,
    FloatValue,
    defaultFileLoader,
    fromPlain,
    toPlain,
    typeOf,
    type EvaluatorOpts,
    type FileLoader,
    type FunctionContext,
    type LoadedFile,
    type Value,
} from "bconfjs/eval";
import {
    Lexer,
    type LexerOpts,
    type Token,
    type TokenizeResult,
    type TokenType,
} from "bconfjs/lexer";
import { Parser, type DocumentNode, type KeyValueNode, type ParserOpts } from "bconfjs/parser";
import { typeDirectives } from "bconfjs/types";

const start = 0;
const errorLoc: SourceLocation = { offset: 0, row: 1, col: 1 };
const skip: DirectiveFn = (_args, _ctx: FunctionContext) => undefined;

describe("subpath exports", () => {
    test("entrypoints expose exactly their public runtime exports", async () => {
        expect(Object.keys(await import("bconfjs"))).toStrictEqual(["BconfError", "default"]);
        expect(Object.keys(await import("bconfjs/diagnostics"))).toStrictEqual([
            "BconfError",
            "LineIndex",
        ]);
        expect(Object.keys(await import("bconfjs/eval"))).toStrictEqual([
            "ArrayValue",
            "BlockValue",
            "Evaluator",
            "FloatValue",
            "defaultFileLoader",
            "fromPlain",
            "toPlain",
            "typeOf",
        ]);
        expect(Object.keys(await import("bconfjs/lexer"))).toStrictEqual(["Lexer"]);
        expect(Object.keys(await import("bconfjs/parser"))).toStrictEqual([
            "Parser",
            "parseTokens",
        ]);
        expect(Object.keys(await import("bconfjs/types"))).toStrictEqual(["typeDirectives"]);
    });

    test("diagnostics exposes errors, codes, and diagnostic helpers", () => {
        const code: ErrorCode = "syntax.unexpected";
        const error = new BconfError(code, "Unexpected character `x`", { loc: errorLoc });
        const diagnostic: Diagnostic = error.toDiagnostic();

        expect(diagnostic.code).toBe(code);
        expect(diagnostic.reason).toBe("Unexpected character `x`");
        expect(error).toBeInstanceOf(BconfError);
    });

    test("other tools can use the diagnostic type with their own codes and severities", () => {
        const { diagnostics } = new Parser("a = ]", { recover: true }).parse();
        const unused: Diagnostic<"lint.unused-variable"> = {
            severity: "warning",
            code: "lint.unused-variable",
            reason: "`$a` is never used",
        };
        const all: Diagnostic<string>[] = [...diagnostics, unused];
        // @ts-expect-error -- without a type argument only bconf's own codes are allowed
        const unknown: Diagnostic = unused;

        expect(all.map(({ severity }) => severity)).toStrictEqual(["error", "warning"]);
        expect(unknown).toBe(unused);
    });

    test("lexer exposes the class, token types, and diagnostics", () => {
        const opts: LexerOpts = { recover: true, filename: "test.bconf" };
        const lexer = new Lexer("a = 1", opts);
        const first: Token = lexer.nextToken();
        const result: TokenizeResult = lexer.tokenize();
        const tokenType: TokenType = "EOF";

        expect(first.type).toBe("Identifier");
        expect(result.tokens.map((token) => token.type)).toStrictEqual([
            "AssignOp",
            "Integer",
            "EOF",
        ]);
        expect(result.diagnostics).toStrictEqual([]);
        expect(lexer.diagnostics).toStrictEqual([]);
        expect(tokenType).toBe("EOF");
    });

    test("parser exposes the class and its options", () => {
        const opts: ParserOpts = { recover: true, filename: "test.bconf" };
        new Lexer("value = ", opts).tokenize();
        const parser = new Parser("value = ", opts);
        const result = parser.parse();
        const document: DocumentNode = result.document;

        expect(document.type).toBe("doc");
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(result.diagnostics[0]?.reason).toBe("Expected a value but found end of input");
        expect(result.diagnostics[0]?.filename).toBe("test.bconf");
    });

    test("eval exposes the evaluator and the default loader", async () => {
        const statement: KeyValueNode = {
            type: "keyValue",
            path: { type: "keyPath", segments: [{ type: "identifier", name: "a", start }], start },
            op: "=",
            value: { type: "int", value: 1, start },
            start,
        };
        const document: DocumentNode = { type: "doc", body: [statement], source: "", start };
        const opts: EvaluatorOpts = { filename: "test.bconf" };
        const evaluator = new Evaluator(opts);
        const { result, exports } = await evaluator.evaluate(document);

        expect(result).toStrictEqual({ a: 1 });
        expect(exports.size).toBe(0);

        const loader: FileLoader = defaultFileLoader;
        const loaded: LoadedFile = { id: "test.bconf", source: "" };

        expect(typeof loader).toBe("function");
        expect(loaded.id).toBe("test.bconf");

        const value: Value = fromPlain({ float: 1.5, list: [1] });
        expect(typeOf(value)).toBe("block");
        expect(toPlain(value)).toStrictEqual({ float: 1.5, list: [1] });
        expect(typeOf(new FloatValue(1.5))).toBe("float");
        expect(new ArrayValue([1]).items).toStrictEqual([1]);
        expect(new BlockValue(new Map([["a", 1]])).entries.get("a")).toBe(1);
    });

    test("root exports remain available alongside subpaths", async () => {
        const value: ResolvedValue = await bconf.parse("a = 1", { filename: "test.bconf" });
        const modifiers: Record<string, ModifierFn> = {
            one: (args, ctx: FunctionContext) => args.length + (ctx.loc.col > 0 ? 1 : 0),
        };
        const directives: Record<string, DirectiveDefinition> = {
            skip,
            discard: { run: skip, discardable: true },
        };

        expect(value).toStrictEqual({ a: 1 });
        expect(
            await bconf.parse("@skip\n@discard\na = one()", { modifiers, directives }),
        ).toStrictEqual({ a: 1 });
        expect(
            await bconf.parse("$T = @type int\nout = $T", { directives: typeDirectives }),
        ).toStrictEqual({
            out: { kind: "int", min: null, max: null, values: null },
        });
        expect(new RootBconfError("eval.internal", "Internal evaluation error: boom").code).toBe(
            "eval.internal",
        );
    });
});
