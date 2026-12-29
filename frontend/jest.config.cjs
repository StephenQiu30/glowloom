const { createRequire } = require("node:module");
const nextJest = require("next/jest");

const tiptapRequire = createRequire(require.resolve("@tiptap/pm/model"));
const prosemirrorModules = Object.fromEntries(
  ["model", "state", "view", "transform", "gapcursor"].map((name) => [
    `^prosemirror-${name}$`,
    tiptapRequire.resolve(`prosemirror-${name}`).replace(/\.cjs$/, ".js"),
  ]),
);

const createConfig = nextJest({ dir: "./" })({
  maxWorkers: 2,
  testTimeout: 15_000,
  fakeTimers: { doNotFake: ["nextTick", "queueMicrotask"] },
  testEnvironment: "<rootDir>/tests/browser-environment.cjs",
  modulePathIgnorePatterns: ["<rootDir>/\\.next/"],
  testMatch: ["<rootDir>/tests/unit/**/*.test.{ts,tsx}"],
  setupFilesAfterEnv: ["<rootDir>/tests/setup.ts"],
  moduleNameMapper: {
    ...prosemirrorModules,
    // The package only exposes an import condition. Next Jest also uses require.
    "^@streamdown/cjk$": "<rootDir>/node_modules/@streamdown/cjk/dist/index.js",
    "^three$": require
      .resolve("three")
      .replace(/three\.cjs$/, "three.module.js"),
    "^yjs$": "<rootDir>/node_modules/yjs/src/index.js",
    "^@/(.*)$": "<rootDir>/src/$1",
    "^@public/(.*)$": "<rootDir>/public/$1",
  },
});

module.exports = async () => ({
  ...(await createConfig()),
  // Jest loads installed ESM packages directly. Next's production transpile
  // list would otherwise compile their ESM entry points to CommonJS.
  transformIgnorePatterns: ["/node_modules/"],
});
