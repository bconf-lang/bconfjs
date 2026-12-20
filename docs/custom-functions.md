# Custom functions

You can add your own modifiers and directives, or replace the built-in ones by using their name. Both
can be async.

## Modifiers

A modifier takes and returns plain JavaScript values:

```js
const config = await bconf.parse("port = double(21)", {
    modifiers: {
        double: ([value]) => value * 2,
    },
});
// { port: 42 }
```

A whole number that you return becomes an integer, and any other number a float. The same goes for
`ctx.toNode`.

## Directives

A directive takes and returns [syntax tree](tooling.md) nodes. Use `ctx.resolve` to get the value of
an argument, and `ctx.toNode` to turn a value into a node:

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

Both kinds of function get the same context as their second argument:

| Member                 | Description                                                           |
| ---------------------- | --------------------------------------------------------------------- |
| `fail(message, opts?)` | Throws an error at the call, with the code `eval.custom`.             |
| `lookup(path)`         | Resolves to the value at a key path from the root, or to `undefined`. |
| `resolve(node)`        | Evaluates an expression or document, and resolves to a plain value.   |
| `evaluate(node)`       | The same, but resolves to a node.                                     |
| `toNode(value)`        | Turns a plain value into a node.                                      |
| `loc`, `filename`      | Where the call is.                                                    |
| `env`, `state`         | The options with the same names.                                      |
