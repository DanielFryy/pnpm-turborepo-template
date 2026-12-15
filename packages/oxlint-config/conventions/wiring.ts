import { binding, functionName, isFunction, rule } from "./shared.ts";
import type { Node, Rule } from "./shared.ts";

const factoryName = /^(?:create|make|build|assemble|construct|init|register|wire|compose)(?:[A-Z_]|$)|Factory$/;
const wiringName = /^(?:register|wire|compose|assemble|bootstrap|configure|setup)(?:[A-Z_]|$)/;

const unwrap = (node: Node): Node => {
  if (node.type === "AwaitExpression") return unwrap(node.argument);

  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "ChainExpression"
  ) {
    return unwrap(node.expression);
  }

  return node;
};

const isFactory = (node: Node) => {
  if (node.type !== "CallExpression") return false;
  const { callee } = node;

  if (callee.type === "Identifier") return factoryName.test(callee.name);

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier" &&
    factoryName.test(callee.property.name)
  );
};

const isWiringFunction = (node: Node) => {
  const { parent } = node;

  if ((parent?.type === "Property" || parent?.type === "MethodDefinition") && parent.key.type === "Identifier") {
    return wiringName.test(parent.key.name);
  }

  return wiringName.test(functionName(node) ?? "");
};

const inWiring = (node: Node) => {
  let child = node;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isFunction(parent)) return isWiringFunction(parent);

    if (parent.type === "CallExpression" && parent.callee !== child && isFactory(parent)) return true;
    child = parent;
  }

  return false;
};

const isLocalConst = (node: Node) => {
  let { parent } = node;
  while (parent && unwrap(parent) !== parent) parent = parent.parent;

  return (
    parent?.type === "VariableDeclarator" &&
    parent.id.type === "Identifier" &&
    parent.parent.type === "VariableDeclaration" &&
    parent.parent.kind === "const"
  );
};

const dependencyWiring = rule({ message: "{{reason}}" })(context => {
  const inspect = (node: Node) => {
    if (node.type !== "CallExpression" || !isFactory(node)) return;
    const shorthand: Node[] = [];
    let wiring = inWiring(node);
    for (const argument of node.arguments) {
      const entries = argument.type === "ObjectExpression" ? argument.properties : [argument];
      for (const entry of entries) {
        const value = entry.type === "Property" ? entry.value : entry;
        if (value.type !== "Identifier") continue;
        const variable = binding({ context, node: value });
        const factory = variable?.defs.find(def => {
          return def.node.type === "VariableDeclarator" && def.node.init && isFactory(unwrap(def.node.init));
        });

        if (factory) wiring = true;
        if (factory && factory.node.start > node.start) {
          const reason = "Initialize this dependency before passing it to the factory.";
          context.report({ node: value, messageId: "convention", data: { reason } });
        }
        if (
          entry.type === "Property" &&
          !entry.computed &&
          !entry.shorthand &&
          entry.key.type === "Identifier" &&
          entry.key.name === value.name &&
          value.name !== "__proto__"
        ) {
          shorthand.push(entry);
        }
      }
    }

    if (!wiring) return;
    for (const entry of shorthand) {
      const reason = "Use property shorthand for this dependency.";
      context.report({ node: entry, messageId: "convention", data: { reason } });
    }

    if (isLocalConst(node)) return;
    const reason = "Assign this factory result to a local const, then pass or return its identifier.";
    context.report({ node, messageId: "convention", data: { reason } });
  };

  const inspectResult = (node: Node) => {
    if (node.type !== "ReturnStatement" && node.type !== "ArrowFunctionExpression") return;
    const result = node.type === "ReturnStatement" ? node.argument : node.body;

    if (!result || result.type === "BlockStatement" || result.type === "Identifier") return;
    let owner: Node | null = node;
    while (owner && !isFunction(owner)) owner = owner.parent;

    if (!owner || !isWiringFunction(owner)) return;

    // A direct factory return gets the more specific diagnostic at the call.
    if (isFactory(unwrap(result))) return;
    const reason = "Store the final result in a local const and return its identifier.";
    context.report({ node: result, messageId: "convention", data: { reason } });
  };

  return { CallExpression: inspect, ReturnStatement: inspectResult, ArrowFunctionExpression: inspectResult };
});

const rules: Record<string, Rule> = { "dependency-wiring": dependencyWiring };

export default rules;
