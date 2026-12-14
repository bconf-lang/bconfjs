# Contributing

## Checks

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format
```

`pnpm test:browser` runs the tests in Chromium.

## Benchmarks

`pnpm bench` measures parsing and evaluation in Node.js, and `pnpm bench:browser` in Chromium. Pass
`-t` to run only some of them, such as `pnpm bench -t evaluate`.

`pnpm test` also checks that both stages take linear time.
