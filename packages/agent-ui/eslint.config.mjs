import tseslint from "typescript-eslint";
import root from "../../eslint.config.mjs";

// Vendored Agent Elements source (21st-sdk/react 0.2.3) is `any`-heavy and cannot pass the repo's
// strict type-checked rules without a rewrite, so it is excluded. Everything Tutorio wrote lives in
// src/tutorio/ and is linted in full; the vendored files call into it for the logic that was fixed.
const VENDORED = [
  "src/*.ts",
  "src/*.tsx",
  "src/components/**",
  "src/hooks/**",
  "src/icons/**",
  "src/data/**",
  "src/tools/**",
  "src/types/**",
  "src/utils/**",
];

export default tseslint.config({ ignores: VENDORED }, ...root, {
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
});
