import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseSync } from "oxc-parser";
import type { RuleTester } from "oxlint/plugins-dev";

export type Rule = Parameters<RuleTester["run"]>[1];

export type Create = NonNullable<Extract<Rule, { create: unknown }>["create"]>;

export type Context = Parameters<Create>[0];

export type Visitor = ReturnType<Create>;

export type Node = Parameters<NonNullable<Visitor[string]>>[0];

export type Settings = Readonly<{
  printWidth?: number;
  sourceAlias?: string;
  renderModule?: string;
  tailwind?: boolean;
  rootClass?: boolean;
}>;

export const settings = (context: Context): Settings => {
  return (context.settings.conventions ?? {}) as Settings;
};

export const width = (context: Context) => settings(context).printWidth ?? 120;

export const children = (node: Node): Node[] => {
  const result: Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (["parent", "loc", "range", "tokens", "comments"].includes(key)) continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === "object" && typeof child.type === "string") result.push(child as Node);
    }
  }

  return result;
};

export const descendants = (node: Node): Node[] => {
  const result: Node[] = [];

  const visit = (current: Node) => {
    result.push(current);
    for (const child of children(current)) visit(child);
  };

  visit(node);

  return result;
};

export const isFunction = (node: Node | null | undefined) => {
  return !!node && ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node.type);
};

export const multiline = (node: Node) => node.loc.start.line !== node.loc.end.line;

export const unexport = (node: Node): Node => {
  return node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
};

type BindingParams = { context: Context; node: Node };

type Variable = ReturnType<Context["sourceCode"]["getScope"]>["variables"][number];

export const binding = (params: BindingParams): Variable | undefined => {
  const { context, node } = params;

  if (node.type !== "Identifier") return undefined;
  const { name } = node;
  let scope: ReturnType<Context["sourceCode"]["getScope"]> | null = context.sourceCode.getScope(node);
  while (scope) {
    const variable = scope.set.get(name);

    if (variable) return variable;
    scope = scope.upper;
  }

  return undefined;
};

export const functionName = (node: Node): string | undefined => {
  if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression") && node.id) return node.id.name;
  const { parent } = node;

  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") return parent.id.name;

  return undefined;
};

export const isSupport = (filename: string) => {
  return /\.(test|spec|stories|hooks)\.[cm]?[jt]sx?$|[/\\]test[/\\]/.test(filename);
};

export const isRoute = (filename: string) => {
  return /[/\\]app[/\\](?:.*[/\\])?(page|layout|loading|error|not-found|template|default)\.[jt]sx?$/.test(filename);
};

export const isComponent = (node: Node): boolean => {
  const name = functionName(node);

  if (!name || !/^[A-Z]/.test(name) || !isFunction(node)) return false;
  const ownNodes: Node[] = [];

  const visit = (current: Node) => {
    if (current !== node && isFunction(current)) return;
    ownNodes.push(current);
    for (const child of children(current)) visit(child);
  };

  visit(node);

  return (
    ownNodes.some(child => child.type === "JSXElement" || child.type === "JSXFragment") ||
    /(?:Provider|Providers|Layout|Page)$/.test(name)
  );
};

export const componentFunctions = (program: Node): Node[] => descendants(program).filter(isComponent);

export const readProgram = (filename: string): Node | undefined => {
  if (!existsSync(filename)) return undefined;
  const source = readFileSync(filename, "utf8");
  const { program, errors } = parseSync(filename, source);
  if (errors.length) throw new Error(`Cannot validate companion file ${filename}: ${errors[0]?.message}`);

  return program as unknown as Node;
};

export const sourceRoot = (filename: string) => {
  const normalized = filename.replaceAll("\\", "/");
  const marker = normalized.lastIndexOf("/src/");

  if (marker >= 0) return normalized.slice(0, marker + 4);
  const app = normalized.indexOf("/app/");

  return app >= 0 ? normalized.slice(0, app) : path.dirname(filename);
};

type ResolveSourceParams = { filename: string; specifier: string; alias?: string };

export const resolveSource = (params: ResolveSourceParams) => {
  const { filename, specifier, alias = "@/" } = params;
  let base: string;
  if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(filename), specifier);
  } else if (specifier.startsWith(alias)) {
    base = path.join(sourceRoot(filename), specifier.slice(alias.length));
  } else {
    return undefined;
  }

  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
    candidate => existsSync(candidate) && statSync(candidate).isFile()
  );
};

type RuleConfig = { message: string; fixable?: boolean };

export const rule = (config: RuleConfig) => {
  const { message, fixable } = config;

  return (create: Create): Rule => {
    return {
      meta: {
        type: "suggestion",
        schema: [],
        messages: { convention: message },
        ...(fixable ? { fixable: "code" as const } : {})
      },
      create
    };
  };
};
