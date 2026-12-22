# File loading

`bconf.load` and `@import` read files through the `loadFile` option, and fail without it. Pass one of
these, or your own:

| Loader          | Import            | Loads                                        |
| --------------- | ----------------- | -------------------------------------------- |
| `loadFile`      | `bconfjs/node`    | Files on disk. Remote files are an error     |
| `loadFileOrUrl` | `bconfjs/node`    | Files on disk, and `http:` and `https:` URLs |
| `loadUrl`       | `bconfjs/browser` | Anything the page or worker can fetch        |

```js
import bconf from "bconfjs";
import { loadFileOrUrl } from "bconfjs/node";

// The file can import others from disk and over HTTP.
const config = await bconf.load("./config.bconf", { loadFile: loadFileOrUrl });
```

`loadUrl` only uses `fetch`, so it also works in other environments that have it.

Relative imports in text passed to `bconf.parse` start from the `filename` option. Without one, the
loaders for Node.js start from the working directory, and `loadUrl` from the page or worker URL.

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
and sends a warning to the `logger`. A `BconfError` is the exception: it always stops evaluation, and
is reported at the import unless it has a location or filename of its own.

## Restricting remote files

Remote files can only import other remote files, never local ones. To also choose which servers are
allowed, or to use your own headers or timeout, wrap a loader:

```js
import { BconfError } from "bconfjs";
import { loadFileOrUrl } from "bconfjs/node";

const config = await bconf.load("./config.bconf", {
    loadFile: (specifier, from) => {
        if (/^https?:/i.test(specifier) && new URL(specifier).host !== "config.example.com") {
            throw new BconfError("eval.invalid-import", `Cannot load ${specifier}: not allowed`);
        }
        return loadFileOrUrl(specifier, from);
    },
});
```

A `BconfError` stops evaluation even if the import is optional. The loaders follow redirects, so a
server you allow can still send a request to another one.
