# Contributing

Thanks for contributing to VegaPulse.

## Local Checks

Run the full verification suite before opening a pull request:

```bash
npm --prefix web ci && npm --prefix web run typecheck && npm --prefix web test && npm --prefix web run build
npm --prefix vega-local-server ci && npm --prefix vega-local-server run build:js && npm --prefix vega-local-server test
npm --prefix vega-app ci && npx --prefix vega-app tsc --noEmit -p vega-app/tsconfig.json && npm --prefix vega-app test
```

If you have the Amazon Vega SDK installed (`source ~/vega/env`), you can also rebuild the `.vpkg` packages:

```bash
npm run build:vpkg
```

## Guidelines

- Keep pull requests focused and include regression tests for behavioral changes.
- Preserve strict loopback, `bridgeToken`, and origin checks across `vega-local-server`, `vega-app`, and `web`.
- Never commit Spotify Client IDs, OAuth tokens, `.env` files, `.spotify-session.local.json`, or generated `.vpkg` binaries.
