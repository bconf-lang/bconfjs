# File loading

`bconf.load` and `@import` read files through a loader. The default one fetches `http:` and `https:`
URLs, and reads everything else from disk in Node.js. Browsers fetch everything.

Relative imports in text passed to `bconf.parse` start from the `filename` option. Without one, they
start from the working directory in Node.js, and from the page or worker URL in browsers.

## Custom loaders

Pass `loadFile` to load files yourself:

```js
const files = {
    "/main.bconf": '...@import "/base.bconf"',
    "/base.bconf": "port = 8080",
};

const config = await bconf.load("/main.bconf", {
    loadFile: (specifier, from) => ({ id: specifier, source: files[specifier] }),
});
// { port: 8080 }
```

`specifier` is the path as written, or the full URL of a remote file. `from` is the file that imports
it. Return these, or a promise of them:

- `id`: the absolute path or URL of the file. Imports in the file resolve from it.
- `source`: the content, as a string or a `Uint8Array`. Prefer bytes, because invalid UTF-8 in them
  is an error. Decoding them yourself usually hides it.

If the loader throws, the file counts as one that cannot be loaded, so an optional import skips it
and sends a warning to the `logger`. A `BconfError` is the exception: it always stops evaluation.

## Restricting remote files

Wrap the default loader to block remote files, or to fetch them with your own headers or timeout:

```js
import { defaultFileLoader } from "bconfjs/eval";

const config = await bconf.load("./config.bconf", {
    loadFile: (specifier, from) => {
        if (/^https?:/i.test(specifier)) {
            throw new Error("Remote files are not allowed");
        }
        return defaultFileLoader(specifier, from);
    },
});
```

The default loader follows redirects, so a server you allow can still send it to another one.

To turn off file access completely, pass `loadFile: null`.
