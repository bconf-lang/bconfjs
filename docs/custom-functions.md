# Custom functions

You can add your own modifiers and directives, or replace the built-in ones by using their name. Both
can be async.

## Modifiers

A modifier takes and returns runtime values:

```js
const config = await bconf.parse("port = double(21)", {
    modifiers: {
        double: ([value]) => value * 2,
    },
});
// { port: 42 }
```

Bconf values map to JavaScript like this:

| Bconf   | JavaScript           |
| ------- | -------------------- |
| string  | `string`             |
| int     | `number` or `bigint` |
| float   | `FloatValue`         |
| boolean | `boolean`            |
| null    | `null`               |
| array   | `Array`              |
| block   | `BlockValue`         |

In JavaScript `5.0` and `5` are the same number, so a float is always a `FloatValue`, even `2.5`.
Operators can use it like a number: `float * 2` and `float > 3` work. `===` and `typeof` do not, so
use the number in its `value` for those. TypeScript also needs `value` for arithmetic.

You can return a plain number. A whole one is an int if JavaScript can hold it exactly, and any other
is a float. Return a `FloatValue` when the result should always be a float: `5.0 * 2` is the number
`10`, which becomes an int.

`typeOf(value)` returns `"string"`, `"int"`, `"float"`, `"boolean"`, `"null"`, `"array"`, or
`"block"`.

A `BlockValue` is a `Map` of the entries in the block, with the variables it declares in
`variables`. Arrays and blocks are shared with the document rather than copied, so don't change the
ones you are given.

To work with plain JavaScript instead, call `toPlain()` on a `BlockValue` or `FloatValue`, or
`toPlain(value)` for any value. It leaves out variables. A modifier can also return a plain value,
including an array or object, which is converted in the same way as `fromPlain`.

`FloatValue`, `BlockValue`, `fromPlain`, `toPlain`, and `typeOf` are exported from `bconfjs/eval`.

## Directives

A directive takes [syntax tree](tooling.md) nodes. It can return a node, a runtime value, a
document, or `undefined` for no result. Returning `null` produces the null value. Use `ctx.resolve`
to get the value of an argument, and `ctx.toNode` to turn a value into a node:

```js
const config = await bconf.parse("retry = @retry 3", {
    directives: {
        retry: async ([limit], ctx) => ctx.toNode({ limit: await ctx.resolve(limit) }),
    },
});
// { retry: { limit: 3 } }
```

You can also return a document node, which counts as a block:

```js
import { Parser } from "bconfjs/parser";

const config = await bconf.parse("...@defaults", {
    directives: {
        defaults: () => new Parser("timeout = 30", { filename: "defaults.bconf" }).parse().document,
    },
});
// { timeout: 30 }
```

Its errors and relative imports use the `filename` you give it. Without one, errors point at the
directive.

To make a directive discardable, define it as `{ run, discardable: true }`:

```js
const config = await bconf.parse("@write\nvalue = 1", {
    directives: {
        write: { run: () => undefined, discardable: true },
    },
});
// { value: 1 }
```

## Context

Both kinds of function get the same context as their second argument. Call its methods on it, as in `ctx.fail(...)`; they don't work when taken out of it.

| Member                   | Description                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node`                   | The call.                                                                                                                                                                |
| `fail(message, opts?)`   | Throws an error at the call, with code `eval.custom`. `opts` can set `code`, `at`, `related`, and `cause`.                                                               |
| `lookup(path, opts?)`    | Resolves to the runtime value at a key path from the root, or to `undefined`. `opts.at` is the argument the path came from.                                              |
| `resolve(node)`          | Evaluates an expression or document, and resolves to a runtime value.                                                                                                    |
| `evaluate(node)`         | The same, but resolves to a node.                                                                                                                                        |
| `toNode(value)`          | Turns a runtime value or plain value into a node.                                                                                                                        |
| `load(specifier, opts?)` | Loads and evaluates a file relative to the calling document, and resolves to `{ block, exports }`. With `opts.optional`, it resolves to `undefined` if the loader fails. |
| `warn(message, opts?)`   | Logs a warning at the call through `logger`. `opts.once` logs a message only once per evaluation, imports included.                                                      |
| `export(name, value)`    | Adds a variable, including its `$`, to the document's exports.                                                                                                           |
| `after(callback)`        | Calls `callback(block)` after evaluation, imports included, with the call's block in its final state.                                                                    |
| `scoped()`               | A context for a new private block. `run(statements)` fills it; nothing reaches the document.                                                                             |
| `loc`, `filename`        | Where the call is.                                                                                                                                                       |
| `env`, `state`           | The options with the same names.                                                                                                                                         |
