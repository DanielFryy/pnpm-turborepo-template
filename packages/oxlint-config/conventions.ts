import functions from "./conventions/functions.ts";
import javascript from "./conventions/javascript.ts";
import next from "./conventions/next.ts";
import react from "./conventions/react.ts";
import wiring from "./conventions/wiring.ts";

import type { Rule } from "./conventions/shared.ts";

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "conventions" },
  rules: { ...javascript, ...functions, ...wiring, ...react, ...next }
};

export default plugin;
