// The build id is injected by Vite's `define` (see vite.config.ts and the
// vitest configs). The client sends it in `hello`; the server asks a client on
// a different build to reload.
declare const __BUILD_ID__: string;
