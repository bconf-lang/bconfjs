import type { SourceLocation } from "../diagnostics/diagnostics.js";

export type TokenType =
    | "Illegal"
    | "EOF"
    | "Text" // Raw text content in strings and comments
    | "Boolean"
    | "Null"
    | "Integer"
    // This only covers exponents like `123e1` since dots are structurally significant,
    // so a float with a decimal point (eg. `123.4`) would be INTEGER DOT INTEGER,
    // while a float that has a decimal point AND an exponent (eg. `123.4e5`) would
    // be INTEGER DOT FLOAT
    | "Float"
    | "Identifier"
    | "MutableVar" // $mutable
    | "ConstantVar" // $$constant
    | "Directive" // @directive
    | "AssignOp" // =
    | "AppendOp" // <<
    | "ConditionalAssignmentOp" // ?=
    | "Dot" // .
    | "Comma" // ,
    | "DollarLeftCurlyBrace" // ${
    | "LeftCurlyBrace" // {
    | "RightCurlyBrace" // }
    | "LeftSquareBracket" // [
    | "RightSquareBracket" // ]
    | "LeftParen" // (
    | "RightParen" // )
    | "Newline" // LF or CRLF
    | "Semicolon" // ;
    | "Spread" // ...
    | "Pipe" // |
    | "Arrow" // =>
    | "Comment" // //
    | "DoubleQuote" // "
    | "TripleQuote" // """
    | "EscapeSequence"; // \n, \t, \uXXXX, \UXXXXXXXX, etc.;

export type Token = {
    type: TokenType;
    literal: string;
    loc: SourceLocation;
};

export type LexerOpts = {
    /**
     * Whether or not an error should be thrown when encountering an illegal token. By default,
     * tokenization continues and illegal tokens are collected and returned
     *
     * @default false
     */
    throwOnIllegal?: boolean;

    /** Optional filename attached to diagnostics produced by the lexer. */
    filename?: string | undefined;
};
