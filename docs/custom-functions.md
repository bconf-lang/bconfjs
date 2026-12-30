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

| Member                   | Description                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node`                   | The call.                                                                                                                                                                |
| `fail(message, opts?)`   | Throws an error at the call, with code `eval.custom`. `opts` can set `code`, `at`, `related`, and `cause`.                                                               |
| `lookup(path)`           | Resolves to the runtime value at a key path from the root, or to `undefined`.                                                                                            |
| `resolve(node)`          | Evaluates an expression or document, and resolves to a runtime value.                                                                                                    |
| `load(specifier, opts?)` | Loads and evaluates a file relative to the calling document, and resolves to `{ block, exports }`. With `opts.optional`, it resolves to `undefined` if the loader fails. |
| `warn(message)`          | Logs a warning at the call through `logger`.                                                                                                                             |
| `mask(text)`             | Hides a secret in errors and warnings, as `env()` does. See [Secrets](#secrets).                                                                                         |
| `export(name, value)`    | Adds a variable, including its `$`, to the document's exports.                                                                                                           |
| `after(callback)`        | Calls `callback(block)` after evaluation, imports included, with the call's block in its final state.                                                                    |
| `scoped()`               | A context for a new private block. `run(statements)` fills it; nothing reaches the document.                                                                             |
| `loc`, `filename`        | Where the call is.                                                                                                                                                       |
| `env`, `state`           | The options with the same names.                                                                                                                                         |

## Secrets

Errors and warnings show `***` instead of the value of an environment variable that `env()` read, also when it is part of a longer string:

```js
await bconf.parse('port = int(env("TOKEN"))', { env: { TOKEN: "sk-1234567890" } });
// BconfError: Cannot convert string `***` to an integer at 1:8
```

A function that gets a secret from somewhere else can hide it with `ctx.mask(text)`. If a modifier returns a string for an argument that contains a secret, as `trim()` does, that string is hidden too.

- Values with fewer than 4 characters, `true` and `false` are not hidden. Values with fewer than 8 characters are only hidden where they are a whole word.
- A value is not found if something else encoded it, such as a space that is `%20` in a URL.
- `error.cause` is left out if its message contains a secret.
- `error.filename` is not changed, so it shows a secret that is part of the path of an imported file.
