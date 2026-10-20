import conventions from "@repo/oxlint-config/conventions";
import config from "@repo/oxlint-config/react-internal";
import { defineConfig } from "oxlint";

const installedComponentRules = Object.fromEntries(
  Object.keys(conventions.rules).map(name => {
    return [`conventions/${name}`, "off" as const];
  })
);

const oxConfig = defineConfig({
  extends: [config],
  plugins: [],
  ignorePatterns: ["dist/**"],
  env: { builtin: true, browser: true, serviceworker: true },
  overrides: [
    {
      files: ["src/components/**"],
      rules: {
        ...installedComponentRules,
        "shadcn/no-restyle": "off",
        "shadcn/no-arbitrary-values": "off",
        "shadcn/require-static-classes": "off"
      }
    }
  ]
});

export default oxConfig;
