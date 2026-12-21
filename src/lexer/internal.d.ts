/** What literal text means. A number that is valid but does not fit is kept separate. */
export type Literal =
    | { type: "int"; value: number | bigint }
    | { type: "float"; value: number }
    | { type: "boolean"; value: boolean }
    | { type: "null" }
    | { type: "out-of-range"; isFloat: boolean };
