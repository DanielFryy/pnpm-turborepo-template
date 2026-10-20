import javascript from "./conventions/javascript.ts";
import next from "./conventions/next.ts";
import react from "./conventions/react.ts";

import type { Rule } from "./conventions/shared.ts";

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "conventions" },
  rules: { ...javascript, ...react, ...next }
};

export default plugin;
