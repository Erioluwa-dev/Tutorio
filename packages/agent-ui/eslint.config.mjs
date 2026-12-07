import tseslint from "typescript-eslint";
import root from "../../eslint.config.mjs";

// Why vendored code is ignored: the Agent Elements source (21st-sdk/react 0.2.3) is `any`-heavy and
// cannot pass the repo's strict type-checked rules without a rewrite. Some of these files carry small
// Tutorio edits (an-agent-chat, tools/{bash,task,mcp}-tool, tools/tool-renderer, tools/tool-row-base,
// utils/format-tool), but those edits only call into src/tutorio/. All Tutorio logic lives in
// src/tutorio/, which is linted in full. Keep it that way: new logic goes there, not in these files.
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
