import { binding, descendants, isFunction, rule } from "./shared.ts";
import type { Context, Node, Rule } from "./shared.ts";

type FunctionNode = Extract<Node, { params: unknown; body: unknown }>;

const visitFunctions = (inspect: (node: FunctionNode) => void) => {
  const visit = (node: Node) => {
    if (
      node.type !== "ArrowFunctionExpression" &&
      node.type !== "FunctionExpression" &&
      node.type !== "FunctionDeclaration"
    ) {
      return;
    }
    inspect(node);
  };

  return { ArrowFunctionExpression: visit, FunctionExpression: visit, FunctionDeclaration: visit };
};

const parameterPattern = (parameter: FunctionNode["params"][number]) => {
  const pattern = parameter.type === "TSParameterProperty" ? parameter.parameter : parameter;

  return pattern.type === "AssignmentPattern" ? pattern.left : pattern;
};

const objectParameters = rule({
  message: "Accept the object parameter by name and destructure it inside the function body."
})(context => {
  return visitFunctions(node => {
    for (const parameter of node.params) {
      const pattern = parameterPattern(parameter);
      if (pattern.type === "ObjectPattern") context.report({ node: pattern, messageId: "convention" });
    }
  });
});

const namedParameterTypes = rule({
  message: "Extract the inline object parameter type into a named type or interface."
})(context => {
  return visitFunctions(node => {
    for (const parameter of node.params) {
      const pattern = parameterPattern(parameter);
      const annotation = pattern.typeAnnotation;
      if (!annotation) continue;
      const literal = descendants(annotation).find(child => child.type === "TSTypeLiteral");
      if (literal) context.report({ node: literal, messageId: "convention" });
    }
  });
});

const isCallback = (node: Node) => {
  const { parent } = node;

  if (!parent) return false;

  if (parent.type === "CallExpression" || parent.type === "NewExpression") return parent.callee !== node;

  return parent.type === "JSXExpressionContainer" && parent.parent.type === "JSXAttribute";
};

type SignatureParams = { context: Context; node: FunctionNode };

const externalSignature = (params: SignatureParams) => {
  const { context, node } = params;
  const { parent } = node;

  if (isCallback(node)) return true;

  if (parent.type === "MethodDefinition" && parent.override) return true;
  const id = parent.type === "VariableDeclarator" ? parent.id : node.id;

  if (id?.type !== "Identifier") return false;
  const annotation = id.typeAnnotation?.typeAnnotation;

  if (annotation?.type === "TSTypeQuery" || annotation?.type === "TSTypeReference") return true;
  const variable = binding({ context, node: id });

  return variable?.references.some(reference => isCallback(reference.identifier));
};

const singleObjectParameter = rule({
  message: "Replace positional parameters with one object parameter named params or config."
})(context => {
  return visitFunctions(node => {
    const positional = node.params.filter(param => param.type !== "Identifier" || param.name !== "this");

    if (positional.length < 2 || externalSignature({ context, node })) return;

    context.report({ node: positional[1]!, messageId: "convention" });
  });
});

const nestedTernary = rule({
  message: "Replace this nested ternary with a named value or a guard that preserves evaluation order."
})(context => {
  const inspect = (node: Node) => {
    for (let parent = node.parent; parent && !isFunction(parent); parent = parent.parent) {
      if (parent.type !== "ConditionalExpression") continue;
      context.report({ node, messageId: "convention" });
      break;
    }
  };

  return { ConditionalExpression: inspect };
});

const rules: Record<string, Rule> = {
  "object-parameters": objectParameters,
  "named-parameter-types": namedParameterTypes,
  "single-object-parameter": singleObjectParameter,
  "no-nested-ternary": nestedTernary
};

export default rules;
