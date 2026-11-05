// Set by esbuild's --define: false in the normal build (dist/, what the DMG ships), true only in the e2e build
// (dist-e2e/, `pnpm --filter @yuri/daemon build:e2e`). Undefined under tsx and vitest, which reads as false.
// Guarding with it lets the bundler drop the e2e fake brain and test door from the shipped daemon entirely.
declare const __YURI_E2E_BUILD__: boolean | undefined
