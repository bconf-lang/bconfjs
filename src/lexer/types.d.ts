import type { Diagnostic } from "../diagnostics/index.d.ts";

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
    /** 0-based UTF-16 code unit offset of the first character. */
    offset: number;
};

export type LexerOpts = {
    /**
     * Whether or not tokenization should continue after an illegal character. When true, illegal
     * characters become `Illegal` tokens and the errors are collected as diagnostics. When false,
     * the lexer throws a `BconfError` on the first illegal character.
     *
     * @default false
     */
    recover?: boolean;

    /**
     * Whether to create tokens for comments. They are checked either way, so an invalid character
     * in a comment is always an error.
     *
     * @default false
     */
    comments?: boolean;

    /** Optional filename attached to diagnostics produced by the lexer. */
    filename?: string | URL | undefined;
};

export type TokenizeResult = {
    tokens: Token[];
    diagnostics: Diagnostic[];
};
