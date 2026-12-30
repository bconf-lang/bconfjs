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

`FloatValue`, `BlockValue`, `fromPlain`, `toPlain`, and `typeOf` are exported from `bconfjs`.

## Directives

A directive takes [syntax tree](tooling.md) nodes, which are not evaluated yet. Use `ctx.resolve` to
get the value of one. It returns the same values as a modifier, or `undefined` for no result:

```js
const config = await bconf.parse("retry = @retry 3", {
    directives: {
        retry: async ([limit], ctx) => ({ limit: await ctx.resolve(limit) }),
    },
});
// { retry: { limit: 3 } }
```

`ctx.resolve` also evaluates a document that you parsed yourself, which becomes a block:

```js
import { Parser } from "bconfjs/tooling";

const config = await bconf.parse("...@defaults", {
    directives: {
        defaults: (_args, ctx) => {
            const parser = new Parser("timeout = 30", { filename: "defaults.bconf" });
            return ctx.resolve(parser.parse().document);
        },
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

## Sensitive values

Values from `env()` are sensitive, so error messages hide them:

```js
await bconf.parse('port = int(env("TOKEN"))', { env: { TOKEN: "sk-live-12345" } });
// Cannot convert `"sk-**********"` to `int` at 1:12
```

Mark any other value with `ctx.sensitive(value)`:

```js
const config = await bconf.parse("db = secrets()", {
    modifiers: {
        secrets: (_args, ctx) => ({ user: "admin", password: ctx.sensitive("hunter2") }),
    },
});
// { db: { user: "admin", password: "hunter2" } }
```

Only errors in the document hide it. The function, other functions, and the result get the ordinary
value.

If a function gets a sensitive value, everything it returns is sensitive as well.
`ctx.sensitive(value, false)` around the whole result says that it is not, such as for the length of
a password.

Messages that you write yourself are not changed. To show a value in one, read it with its mark and
let `writeValue` hide it:

```js
import bconf, { readItem, writeValue } from "bconfjs";

await bconf.parse('port = port(env("TOKEN"))', {
    env: { TOKEN: "sk-live-12345" },
    modifiers: {
        port: (args, ctx) =>
            typeof args[0] === "number"
                ? args[0]
                : ctx.fail(`Expected a port, found ${writeValue(readItem(args, 0))}`),
    },
});
// Expected a port, found `"sk-**********"` at 1:8
```

The built-in functions use the same ones, which are exported from `bconfjs`:

| Function                   | Description                                                                |
| -------------------------- | -------------------------------------------------------------------------- |
| `readItem(container, key)` | Reads a value from `args`, an array, or a block, with its mark.            |
| `readKey(block, key)`      | Returns a key with its mark, because a key can be sensitive too.           |
| `isSensitive(item)`        | Whether it is sensitive.                                                   |
| `unmark(item)`             | The value without its mark.                                                |
| `writeValue(item)`         | Writes it as bconf does, in backticks. An array or block becomes its type. |
| `shownText(item)`          | The text of a string or other primitive, for a name or path in a message.  |

Directives get a value with its mark from `ctx.resolveItem(node)`. It does not count as a value that
the function got, so return the item itself or mark what you make from it.

Two things still show a sensitive value: `error.cause`, and the file name in errors from a remote
file whose URL has one in it.

## Built-in functions

`bconfjs` has every built-in modifier and directive. `bconfjs/core` has none of them registered and
exports each one, so that your bundle and your documents only have the ones you choose:

```js
import bconf, { env, importDirective, ref } from "bconfjs/core";

const config = await bconf.parse('host = env("HOST", "localhost")', {
    modifiers: { env, ref },
    directives: { import: importDirective },
});
// { host: "localhost" }
```

Calling any other function is an error, so valid bconf documents can fail. Modifiers are exported
with the name they have in bconf. The directives are `bconfDirective`, `declareDirective`,
`exportDirective`, `importDirective`, `schemaDirective` and `typeDirective`.

`allTypeDirectives` has `@type`, `@schema` and `@declare`, which are most useful together:

```js
import bconf, { allTypeDirectives, importDirective } from "bconfjs/core";

const config = await bconf.parse("@schema { port = @type int }\nport = 8080", {
    directives: { import: importDirective, ...allTypeDirectives },
});
// { port: 8080 }
```

## Context

Both kinds of function get the same context as their second argument. Call its methods on it, as in `ctx.fail(...)`; they don't work when taken out of it.

| Member                           | Description                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node`                           | The call.                                                                                                                                                                |
| `fail(message, opts?)`           | Throws an error at the call, with code `eval.custom`. `opts` can set `code`, `at`, `related`, and `cause`.                                                               |
| `lookup(path)`                   | Resolves to the runtime value at a key path from the root, or to `undefined`.                                                                                            |
| `resolve(node)`                  | Evaluates an expression or document, and resolves to a runtime value.                                                                                                    |
| `resolveItem(node)`              | The same as `resolve`, with the [mark](#sensitive-values) of the value.                                                                                                  |
| `sensitive(value, isSensitive?)` | Marks a value as [sensitive](#sensitive-values), or with `false` as not sensitive.                                                                                       |
| `load(specifier, opts?)`         | Loads and evaluates a file relative to the calling document, and resolves to `{ block, exports }`. With `opts.optional`, it resolves to `undefined` if the loader fails. |
| `warn(message)`                  | Logs a warning at the call through `logger`.                                                                                                                             |
| `export(name, value)`            | Adds a variable, including its `$`, to the document's exports.                                                                                                           |
| `after(callback)`                | Calls `callback(block)` after evaluation, imports included, with the call's block in its final state.                                                                    |
| `scoped()`                       | A context for a new private block. `run(statements)` fills it; nothing reaches the document.                                                                             |
| `loc`, `filename`                | Where the call is.                                                                                                                                                       |
| `env`, `state`                   | The options with the same names.                                                                                                                                         |
