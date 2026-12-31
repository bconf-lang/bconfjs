import { describe, expect, test } from "vitest";
import bconf, {
    BconfError,
    BlockValue,
    FloatValue,
    fromPlain,
    toPlain,
    typeOf,
    type DirectiveDefinition,
    type DirectiveFn,
    type FunctionContext,
    type ModifierFn,
    type ResolvedValue,
    type Value,
} from "bconfjs";
import {
    Evaluator,
    Lexer,
    Parser,
    type Diagnostic,
    type DocumentNode,
    type ErrorCode,
    type EvaluatorOpts,
    type KeyValueNode,
    type LexerOpts,
    type ParserOpts,
    type SourceLocation,
    type Token,
    type TokenizeResult,
    type TokenType,
} from "bconfjs/tooling";
import core, { allTypeDirectives, env, importDirective, ref } from "bconfjs/core";

const start = 0;
const errorLoc: SourceLocation = { offset: 0, row: 1, col: 1 };
const skip: DirectiveFn = (_args, _ctx: FunctionContext) => undefined;

describe("subpath exports", () => {
    test("entrypoints expose exactly their public runtime exports", async () => {
        expect(Object.keys(await import("bconfjs"))).toStrictEqual([
            "BconfError",
            "BlockValue",
            "FloatValue",
            "default",
            "fromPlain",
            "isSensitive",
            "readItem",
            "readKey",
            "shownText",
            "toPlain",
            "typeOf",
            "unmark",
            "version",
            "writeValue",
        ]);
        expect(Object.keys(await import("bconfjs/browser"))).toStrictEqual(["loadUrl"]);
        const names = Object.keys(await import("bconfjs/core"));
        expect(names.filter((name) => name.endsWith("Directive"))).toStrictEqual([
            "bconfDirective",
            "declareDirective",
            "exportDirective",
            "importDirective",
            "schemaDirective",
            "typeDirective",
        ]);
        // The rest is what the root has, `allTypeDirectives`, and 26 modifiers.
        expect(names).toHaveLength(12 + 7 + 1 + 26);
        expect(Object.keys(await import("bconfjs/tooling"))).toStrictEqual([
            "Evaluator",
            "Lexer",
            "LineIndex",
            "Parser",
            "describeMismatch",
            "findKeyTypes",
            "findMismatches",
            "parseTokens",
        ]);
    });

    test("core only has the functions that are passed to it", async () => {
        const opts = {
            modifiers: { ref, env },
            directives: { import: importDirective },
            loadFile: (): { id: string; source: string } => ({ id: "/base", source: "b = 2" }),
        };

        expect(
            await core.parse('a = env("A", "1")\nc = ref("a")\n...@import "/base"', opts),
        ).toStrictEqual({ a: "1", b: 2, c: "1" });
        await expect(core.parse('a = int("1")', opts)).rejects.toThrow("Unknown modifier `int`");
        await expect(core.parse("@export {}", opts)).rejects.toThrow("Unknown directive `@export`");
    });

    test("allTypeDirectives adds the type directives to core", async () => {
        const source = "@declare modifier m\n@schema { port = @type int }\nport = ";
        const opts = { directives: { ...allTypeDirectives } };

        expect(await core.parse(`${source}1`, opts)).toStrictEqual({ port: 1 });
        await expect(core.parse(`${source}"1"`, opts)).rejects.toThrow("Expected `int`");
    });

    test("the root has the built-in functions, and options can replace them", async () => {
        const modifiers = { lower: (): string => "replaced" };
        expect(await bconf.parse('a = lower("A")\nb = upper("b")', { modifiers })).toStrictEqual({
            a: "replaced",
            b: "B",
        });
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
        expect(result.diagnostics[0]?.reason).toBe("Expected a value, found end of input");
        expect(result.diagnostics[0]?.filename).toBe("test.bconf");
    });

    test("eval exposes the evaluator and runtime values", async () => {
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

        const value: Value = fromPlain({ float: 1.5, list: [1] });
        expect(typeOf(value)).toBe("block");
        expect(toPlain(value)).toStrictEqual({ float: 1.5, list: [1] });
        expect(typeOf(new FloatValue(1.5))).toBe("float");
        expect(new BlockValue([["a", 1]]).get("a")).toBe(1);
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
        expect(new BconfError("eval.internal", "Internal evaluation error: boom").code).toBe(
            "eval.internal",
        );
    });
});
