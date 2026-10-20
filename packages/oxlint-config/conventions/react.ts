import path from "node:path";

import {
  binding,
  componentFunctions,
  descendants,
  functionName,
  isComponent,
  isFunction,
  isRoute,
  isSupport,
  multiline,
  readProgram,
  resolveSource,
  rule,
  settings,
  unexport
} from "./shared.ts";
import type { Node, Rule } from "./shared.ts";

export const importedType = (
  program: Node,
  name: string,
  filename: string,
  sourceAlias = "@/"
): { node: Node; program: Node; filename: string } | undefined => {
  for (const statement of program.type === "Program" ? program.body : []) {
    const declaration = unexport(statement);

    if (
      (declaration.type === "TSTypeAliasDeclaration" || declaration.type === "TSInterfaceDeclaration") &&
      declaration.id.name === name
    ) {
      return { node: declaration, program, filename };
    }
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers ?? []) {
      if (specifier.local.name !== name || specifier.type !== "ImportSpecifier") continue;
      const target = resolveSource(filename, statement.source.value, sourceAlias);
      const targetProgram = target && readProgram(target);
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
      if (targetProgram && targetProgram.type === "Program") {
        const node = targetProgram.body.map(unexport).find(item => {
          return (
            (item.type === "TSTypeAliasDeclaration" || item.type === "TSInterfaceDeclaration") &&
            item.id.name === imported
          );
        });

        if (node) return { node, program: targetProgram, filename: target };
      }
    }
  }

  return undefined;
};

export const readonlyType = (
  node: Node,
  program: Node,
  filename: string,
  visited = new Set<string>(),
  sourceAlias = "@/"
): boolean => {
  if (node.type === "TSTypeAnnotation" || node.type === "TSTypeAliasDeclaration") {
    return readonlyType(node.typeAnnotation, program, filename, visited, sourceAlias);
  }

  if (node.type !== "TSTypeReference" || node.typeName.type !== "Identifier") return false;
  const name = node.typeName.name;

  if (name === "Readonly") return true;
  const key = `${filename}:${name}`;

  if (visited.has(key)) return false;
  visited.add(key);
  const resolved = importedType(program, name, filename, sourceAlias);

  if (!resolved) return false;
  const { node: resolvedNode, program: resolvedProgram, filename: resolvedFile } = resolved;

  return readonlyType(resolvedNode, resolvedProgram, resolvedFile, visited, sourceAlias);
};

const shape = rule(
  "Declare one PascalCase const arrow component in a matching directory/file and default-export it separately.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename)) return {};

    const inspect = (program: Node) => {
      const components = componentFunctions(program);
      for (const node of components) {
        const name = functionName(node)!;
        const { parent } = node;
        const isConst =
          parent?.type === "VariableDeclarator" &&
          parent.parent.type === "VariableDeclaration" &&
          parent.parent.kind === "const";
        const exported =
          program.type === "Program" &&
          program.body.some(item => {
            return (
              item.type === "ExportDefaultDeclaration" &&
              item.declaration.type === "Identifier" &&
              item.declaration.name === name
            );
          });
        const filename = path.basename(lintFilename).replace(/\.[^.]+$/, "");
        const directory = path.basename(path.dirname(lintFilename));
        const location = isRoute(lintFilename) || (filename === name && directory === name);
        if (node.type !== "ArrowFunctionExpression" || !isConst || !exported || !location || components.length > 1) {
          context.report({ node, messageId: "convention" });
        }
      }
    };

    return { "Program:exit": inspect };
  }
);

const files = rule(
  "Keep component types, hooks, and helpers in matching sibling files with the prescribed header.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename)) return {};

    const inspect = (program: Node) => {
      const { filename, sourceCode, report } = context;
      const basename = path.basename(filename);
      const typeFile = basename.match(/^([A-Z]\w*)\.types\.ts$/);
      const helperFile = basename.match(/^([A-Z]\w*)\.helpers\.ts$/);
      const name = typeFile?.[1] ?? helperFile?.[1];
      if (name && name !== "App") {
        const header = `// ${name} ${typeFile ? "types and interfaces" : "helper functions and data"}`;
        if (sourceCode.lines[0] !== header) report({ node: program, messageId: "convention" });
      }
      const components = componentFunctions(program);

      if (!components.length && !helperFile) return;
      for (const statement of program.type === "Program" ? program.body : []) {
        const node = unexport(statement);
        if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") {
          report({ node, messageId: "convention" });
        }
        if (helperFile) {
          for (const item of descendants(node)) {
            if (
              (item.type === "CallExpression" &&
                item.callee.type === "Identifier" &&
                /^use[A-Z]/.test(item.callee.name)) ||
              (isFunction(item) && /^use[A-Z]/.test(functionName(item) ?? ""))
            ) {
              report({ node: item, messageId: "convention" });
            }
          }
        } else if (!isRoute(filename)) {
          if (node.type === "FunctionDeclaration" && !isComponent(node)) report({ node, messageId: "convention" });
          if (node.type === "VariableDeclaration") {
            for (const declaration of node.declarations) {
              const { init } = declaration;
              if (init && !components.includes(init)) {
                report({ node: declaration, messageId: "convention" });
              }
            }
          }
        }
      }
    };

    return { "Program:exit": inspect };
  }
);

const props = rule(
  "Use props with the imported ComponentNameProps as Props alias; make the complete props readonly exactly once.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename) || isRoute(lintFilename)) return {};

    const inspect = (node: Node) => {
      if (
        !isComponent(node) ||
        (node.type !== "ArrowFunctionExpression" &&
          node.type !== "FunctionDeclaration" &&
          node.type !== "FunctionExpression")
      ) {
        return;
      }
      const parameter = node.params[0];

      if (!parameter) return;
      const { sourceCode, filename, report } = context;
      const { ast } = sourceCode;
      if (parameter.type !== "Identifier" || parameter.name !== "props" || !parameter.typeAnnotation) {
        report({ node: parameter, messageId: "convention" });

        return;
      }
      const name = functionName(node)!;
      const alias = ast.body.find(item => {
        return (
          item.type === "ImportDeclaration" &&
          item.importKind === "type" &&
          item.specifiers.some(specifier => {
            return (
              specifier.type === "ImportSpecifier" &&
              specifier.local.name === "Props" &&
              specifier.imported.type === "Identifier" &&
              specifier.imported.name === `${name}Props`
            );
          })
        );
      });
      const annotation = parameter.typeAnnotation.typeAnnotation;
      const wrapped =
        annotation.type === "TSTypeReference" &&
        annotation.typeName.type === "Identifier" &&
        annotation.typeName.name === "Readonly";
      const inner = wrapped ? annotation.typeArguments?.params[0] : annotation;
      const correctAlias =
        inner?.type === "TSTypeReference" && inner.typeName.type === "Identifier" && inner.typeName.name === "Props";
      const resolved = importedType(ast, "Props", filename, settings(context).sourceAlias);
      let alreadyReadonly = false;
      if (resolved) {
        const { node: resolvedNode, program: resolvedProgram, filename: resolvedFile } = resolved;
        alreadyReadonly = readonlyType(
          resolvedNode,
          resolvedProgram,
          resolvedFile,
          new Set(),
          settings(context).sourceAlias
        );
      }

      if (!(!alias || !correctAlias || !resolved || (alreadyReadonly ? wrapped : !wrapped))) return;

      report({ node: parameter, messageId: "convention" });
    };

    return { ArrowFunctionExpression: inspect, FunctionDeclaration: inspect, FunctionExpression: inspect };
  }
);

const renderTest = rule(
  "Add a sibling render test that imports this component and renders it with the project's shared render helper.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename)) return {};

    const inspect = (program: Node) => {
      const components = componentFunctions(program);

      if (!components.length) return;
      const stem = lintFilename.replace(/\.[^.]+$/, "");
      const test = readProgram(`${stem}.test.tsx`) ?? readProgram(`${stem}.spec.tsx`);
      const module = settings(context).renderModule ?? "setupTests";
      let rendered = false;
      if (test?.type === "Program") {
        const imports = test.body.filter(item => item.type === "ImportDeclaration");
        const renderer = imports
          .find(item => item.source.value === module)
          ?.specifiers.find(item => {
            return (
              item.type === "ImportSpecifier" && item.imported.type === "Identifier" && item.imported.name === "render"
            );
          });
        const imported = imports
          .find(item => {
            const { value } = item.source;

            return (
              value.startsWith(".") &&
              path.resolve(path.dirname(lintFilename), value).replace(/\.[jt]sx?$/, "") === stem
            );
          })
          ?.specifiers.find(item => item.type === "ImportDefaultSpecifier");
        if (renderer && imported) {
          rendered = descendants(test).some(node => {
            return (
              node.type === "CallExpression" &&
              node.callee.type === "Identifier" &&
              node.callee.name === renderer.local.name &&
              node.arguments.some(argument => {
                return descendants(argument).some(child => {
                  return (
                    child.type === "JSXOpeningElement" &&
                    child.name.type === "JSXIdentifier" &&
                    child.name.name === imported.local.name
                  );
                });
              })
            );
          });
        }
      }
      if (!rendered) context.report({ node: components[0]!, messageId: "convention" });
    };

    return { "Program:exit": inspect };
  }
);

const aliases = rule(
  "Use the configured source alias across directories and a relative path for component siblings.",
  context => {
    const { filename: lintFilename } = context;

    const inspect = (node: Node) => {
      if (node.type !== "ImportDeclaration") return;
      const alias = settings(context).sourceAlias;

      if (!alias) return;
      const { value } = node.source;
      const resolved = resolveSource(lintFilename, value, alias);

      if (!resolved) return;
      const sibling = path.dirname(resolved) === path.dirname(lintFilename);

      if (!((value.startsWith("../") && !sibling) || (value.startsWith(alias) && sibling))) return;

      context.report({ node: node.source, messageId: "convention" });
    };

    return { ImportDeclaration: inspect };
  }
);

const pureHelpers = rule(
  "Keep helper functions free of visible external mutation, browser effects, and hooks.",
  context => {
    const { filename: lintFilename } = context;

    if (!/\.helpers\.[jt]s$/.test(lintFilename)) return {};

    const inspect = (node: Node) => {
      if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
        const target = node.type === "AssignmentExpression" ? node.left : node.argument;
        const identifier =
          target.type === "Identifier"
            ? target
            : target.type === "MemberExpression" && target.object.type === "Identifier"
              ? target.object
              : undefined;

        if (!identifier) return;
        const variable = binding(context, identifier, identifier.name);
        const scope = context.sourceCode.getScope(node).variableScope;
        if (
          !variable ||
          variable.scope.variableScope !== scope ||
          variable.defs.some(def => def.type === "Parameter")
        ) {
          context.report({ node, messageId: "convention" });
        }
      }

      if (node.type !== "CallExpression") return;
      const names = descendants(node.callee)
        .filter(item => item.type === "Identifier")
        .map(item => item.name);

      if (!names.some(name => /^(fetch|alert|localStorage|sessionStorage|document|window|use[A-Z].*)$/.test(name))) {
        return;
      }

      context.report({ node, messageId: "convention" });
    };

    return { AssignmentExpression: inspect, UpdateExpression: inspect, CallExpression: inspect };
  }
);

const handlers = rule(
  "Name local JSX handlers <subject><Event>Handler and extract callbacks that span multiple lines.",
  context => {
    const inspect = (node: Node) => {
      if (
        node.type !== "JSXAttribute" ||
        node.name.type !== "JSXIdentifier" ||
        !/^on[A-Z]/.test(node.name.name) ||
        node.value?.type !== "JSXExpressionContainer"
      ) {
        return;
      }
      const { expression } = node.value;
      if (isFunction(expression)) {
        if (multiline(expression)) context.report({ node: expression, messageId: "convention" });

        return;
      }

      if (expression.type !== "Identifier") return;
      const variable = binding(context, expression, expression.name);
      const local = variable?.defs.some(
        def => def.type === "FunctionName" || (def.node.type === "VariableDeclarator" && isFunction(def.node.init))
      );

      if (!local) return;
      const suffix = `${node.name.name.slice(2)}Handler`;

      if (
        !(
          !expression.name.endsWith(suffix) ||
          expression.name.length === suffix.length ||
          !/^[a-z]/.test(expression.name)
        )
      ) {
        return;
      }

      context.report({ node: expression, messageId: "convention" });
    };

    return { JSXAttribute: inspect };
  }
);

const conditionalJsx = rule("Render conditional JSX as condition ? <Element /> : null.", context => {
  const inspect = (node: Node) => {
    if (node.type !== "LogicalExpression" || node.operator !== "&&") return;

    if (node.parent.type !== "JSXExpressionContainer" && node.parent.type !== "ReturnStatement") return;

    if (!descendants(node.right).some(child => child.type === "JSXElement" || child.type === "JSXFragment")) return;
    // Falsy numbers and strings render differently, so this is deliberately diagnostic-only.
    context.report({ node, messageId: "convention" });
  };

  return { LogicalExpression: inspect };
});

const tailwind = rule(
  "Merge caller className last with twMerge; preserve the configured component root class.",
  context => {
    const { filename: lintFilename } = context;

    if (!settings(context).tailwind || isSupport(lintFilename)) return {};

    const inspect = (program: Node) => {
      const { sourceCode, report } = context;
      const mergeNames = new Set(
        sourceCode.ast.body.flatMap(item => {
          if (item.type !== "ImportDeclaration" || item.source.value !== "tailwind-merge") return [];

          return item.specifiers
            .filter(specifier => {
              return (
                specifier.type === "ImportSpecifier" &&
                specifier.imported.type === "Identifier" &&
                specifier.imported.name === "twMerge"
              );
            })
            .map(specifier => specifier.local.name);
        })
      );
      for (const node of descendants(program)) {
        if (
          node.type !== "JSXAttribute" ||
          node.name.type !== "JSXIdentifier" ||
          node.name.name !== "className" ||
          node.value?.type !== "JSXExpressionContainer"
        ) {
          continue;
        }
        const expression = node.value.expression;
        const caller = descendants(expression).find(item => {
          if (item.type !== "Identifier") return false;
          const variable = binding(context, item, item.name);

          return variable?.defs.some(def => {
            return (
              def.node.type === "VariableDeclarator" &&
              def.node.id.type === "ObjectPattern" &&
              def.node.id.properties.some(property => {
                return (
                  property.type === "Property" &&
                  property.key.type === "Identifier" &&
                  property.key.name === "className" &&
                  property.value.type === "Identifier" &&
                  property.value.name === item.name
                );
              })
            );
          });
        });
        if (!caller) continue;
        const merged =
          expression.type === "CallExpression" &&
          expression.callee.type === "Identifier" &&
          mergeNames.has(expression.callee.name);
        const last = merged ? expression.arguments.at(-1) : undefined;
        if (!merged || last?.type !== "Identifier" || caller.type !== "Identifier" || last.name !== caller.name) {
          report({ node, messageId: "convention" });
        }
      }

      if (!settings(context).rootClass) return;
      for (const component of componentFunctions(program)) {
        const root = descendants(component).find(node => node.type === "JSXOpeningElement");
        if (!root || root.type !== "JSXOpeningElement") continue;
        const attribute = root.attributes.find(
          item => item.type === "JSXAttribute" && item.name.type === "JSXIdentifier" && item.name.name === "className"
        );
        const name = functionName(component)!;
        if (
          !attribute ||
          !descendants(attribute).some(item => {
            return item.type === "Literal" && typeof item.value === "string" && item.value.split(/\s+/).includes(name);
          })
        ) {
          report({ node: root, messageId: "convention" });
        }
      }
    };

    return { "Program:exit": inspect };
  }
);

const spreads = rule(
  "Remove unchanged props already supplied by a spread, or pass a deliberate subset for repeated object props.",
  context => {
    const inspect = (node: Node) => {
      if (node.type !== "JSXOpeningElement") return;
      const spreadNames = new Set<string>();
      const properties = new Map<unknown, Node[]>();
      for (const attribute of node.attributes) {
        if (attribute.type === "JSXSpreadAttribute") {
          if (attribute.argument.type === "Identifier") spreadNames.add(attribute.argument.name);
          continue;
        }
        if (attribute.name.type !== "JSXIdentifier" || attribute.value?.type !== "JSXExpressionContainer") continue;
        const propName = attribute.name.name;
        const value = attribute.value.expression;
        if (
          value.type === "MemberExpression" &&
          value.object.type === "Identifier" &&
          !value.computed &&
          value.property.type === "Identifier" &&
          value.property.name === propName
        ) {
          if (spreadNames.has(value.object.name)) context.report({ node: attribute, messageId: "convention" });
          const variable = binding(context, value.object, value.object.name);
          if (variable) properties.set(variable, [...(properties.get(variable) ?? []), attribute]);
        }
        if (value.type === "Identifier") {
          const variable = binding(context, value, value.name);
          const duplicate = variable?.defs.some(def => {
            if (
              def.node.type !== "VariableDeclarator" ||
              def.node.id.type !== "ObjectPattern" ||
              def.node.init?.type !== "Identifier" ||
              !spreadNames.has(def.node.init.name)
            ) {
              return false;
            }

            return def.node.id.properties.some(property => {
              return (
                property.type === "Property" &&
                property.key.type === "Identifier" &&
                property.key.name === propName &&
                property.value.type === "Identifier" &&
                property.value.name === value.name
              );
            });
          });
          if (duplicate) context.report({ node: attribute, messageId: "convention" });
        }
      }

      if (node.name.type !== "JSXIdentifier" || !/^[A-Z]/.test(node.name.name)) return;
      for (const uses of properties.values()) {
        if (uses.length > 1 && spreadNames.size === 0) context.report({ node: uses[1]!, messageId: "convention" });
      }
    };

    return { JSXOpeningElement: inspect };
  }
);

const componentLength = rule(
  "Keep component files below 150 code lines; extract focused components or helpers.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename) || isRoute(lintFilename)) return {};

    const inspect = (program: Node) => {
      if (!componentFunctions(program).length) return;
      const lines = new Set<number>();
      for (const token of context.sourceCode.getTokens(program)) {
        const { loc } = token;
        const { start, end } = loc;
        for (let line = start.line; line <= end.line; line++) lines.add(line);
      }
      if (lines.size >= 150) context.report({ node: program, messageId: "convention" });
    };

    return { "Program:exit": inspect };
  }
);

const rules: Record<string, Rule> = {
  "component-shape": shape,
  "component-files": files,
  "component-props": props,
  "component-render-test": renderTest,
  "component-imports": aliases,
  "pure-helpers": pureHelpers,
  "jsx-handlers": handlers,
  "conditional-jsx": conditionalJsx,
  "tailwind-classname": tailwind,
  "jsx-prop-spreads": spreads,
  "component-length": componentLength
};

export default rules;
