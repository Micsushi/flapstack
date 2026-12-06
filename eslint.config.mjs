import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"

export default [
  {
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
  },
  {
    ignores: [
      "node_modules/**",
      ".generated/**",
      ".local-evidence/**",
      "out/**",
      "dist/**",
      "release/**",
      "release-preview/**",
      "coverage/**",
      "resources/bin/**",
      "native/**/target/**",
      "package-lock.json",
      "bun.lock",
      "bun.lockb",
    ],
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
      "react-hooks": reactHooks,
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parser: tseslint.parser,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      "no-async-promise-executor": "error",
      "no-debugger": "off",
      "no-constant-binary-expression": "error",
      "no-control-regex": "off",
      "no-empty-pattern": "error",
      "no-irregular-whitespace": "error",
      "no-loss-of-precision": "error",
      "no-misleading-character-class": "error",
      "no-new-native-nonconstructor": "error",
      "no-obj-calls": "error",
      "no-prototype-builtins": "off",
      "no-regex-spaces": "error",
      "no-sparse-arrays": "error",
      "no-unexpected-multiline": "error",
      "no-unsafe-finally": "error",
      "no-unsafe-negation": "error",
      "no-unused-vars": "off",
      "no-undef": "off",
    },
  },
  {
    files: ["scripts/**/*.{mjs,cjs,js}"],
    rules: { "no-undef": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx,mts,cts}"],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": "allow-with-description", "ts-ignore": true, "ts-nocheck": true },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx,mts,cts}"],
    ignores: ["**/*.d.{ts,mts,cts}"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    files: ["src/renderer/**/*.{js,jsx,ts,tsx}"],
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
]
