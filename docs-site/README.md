# TanCommerce documentation site

The site is a React application using the starter’s shadcn `ui-sdk-rhea` components and UI SDK primitives. The build pre-renders the page to HTML, so documentation and image links remain available when JavaScript is disabled.

```sh
cd docs-site
pnpm --ignore-workspace install --frozen-lockfile
pnpm --ignore-workspace run dev
pnpm --ignore-workspace run typecheck
pnpm --ignore-workspace run test
pnpm --ignore-workspace run build
cf deploy dist --dry-run
cf deploy dist
```

Deploy the built `dist` directory, rather than the source directory, so the browser receives the bundled viewer.
