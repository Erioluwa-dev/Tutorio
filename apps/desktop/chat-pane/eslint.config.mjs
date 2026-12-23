import tseslint from "typescript-eslint";
import root from "../../../eslint.config.mjs";

export default tseslint.config(...root, {
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
});
