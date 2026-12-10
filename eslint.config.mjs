import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Dropdowns are always components/CustomSelect (or DatePicker for dates).
    // A native <select> opens the operating system's own picker, which looks
    // nothing like the rest of the app.
    files: ["**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXOpeningElement[name.name='select']",
          message: "Use components/CustomSelect instead of a native <select>.",
        },
        {
          selector: "JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'][value.value='date']",
          message: "Use components/DatePicker instead of <input type=\"date\">.",
        },
        {
          selector: "JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'][value.value='time']",
          message: "Use components/TimeSelect instead of <input type=\"time\">.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // The dev build lives here (next.config.ts) so iCloud skips it.
    ".next.nosync/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Scratch directory: git-ignored working files, not source.
    "tmp/**",
  ]),
]);

export default eslintConfig;
