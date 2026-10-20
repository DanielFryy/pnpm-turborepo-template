import path from "node:path";

import { importedType, readonlyType } from "./react.ts";
import {
  componentFunctions,
  descendants,
  functionName,
  isSupport,
  readProgram,
  resolveSource,
  rule,
  settings,
  sourceRoot,
  unexport
} from "./shared.ts";
import type { Node, Rule } from "./shared.ts";

const pageFile = (filename: string) => /[/\\]app[/\\](?:.*[/\\])?page\.[jt]sx?$/.test(filename);

const routeFile = (filename: string) => /[/\\]app[/\\](?:.*[/\\])?(page|layout)\.[jt]sx?$/.test(filename);

const serverPage = rule("Keep route pages on the server; move client behavior into child components.", context => {
  if (!pageFile(context.filename)) return {};

  const inspect = (node: Node) => {
    if (!(node.type === "ExpressionStatement" && node.directive === "use client")) return;

    context.report({ node, messageId: "convention" });
  };

  return { ExpressionStatement: inspect };
});

const metadata = rule("Export this page's own metadata with the Metadata type imported from next.", context => {
  if (!pageFile(context.filename)) return {};

  const inspect = (program: Node) => {
    if (program.type !== "Program") return;
    const names = new Set(
      program.body.flatMap(node => {
        if (node.type !== "ImportDeclaration" || node.source.value !== "next") return [];

        return node.specifiers
          .filter(item => {
            return (
              item.type === "ImportSpecifier" &&
              item.imported.type === "Identifier" &&
              item.imported.name === "Metadata"
            );
          })
          .map(item => item.local.name);
      })
    );
    const valid = program.body.some(statement => {
      if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") {
        return false;
      }

      return statement.declaration.declarations.some(declaration => {
        if (declaration.id.type !== "Identifier" || declaration.id.name !== "metadata" || !declaration.init) {
          return false;
        }
        const annotation = declaration.id.typeAnnotation?.typeAnnotation;

        return (
          annotation?.type === "TSTypeReference" &&
          annotation.typeName.type === "Identifier" &&
          names.has(annotation.typeName.name)
        );
      });
    });
    if (!valid) context.report({ node: program, messageId: "convention" });
  };

  return { Program: inspect };
});

const pageComposition = rule(
  "Use a named *Page const arrow shell; move feature markup and behavior into child components.",
  context => {
    const { filename: lintFilename } = context;

    if (!pageFile(lintFilename)) return {};

    const inspect = (program: Node) => {
      if (program.type !== "Program") return;
      const exported = program.body.find(node => node.type === "ExportDefaultDeclaration");
      const name =
        exported?.type === "ExportDefaultDeclaration" && exported.declaration.type === "Identifier"
          ? exported.declaration.name
          : "";
      const components = componentFunctions(program);
      const page = components.find(node => functionName(node) === name);
      const validShape =
        page?.type === "ArrowFunctionExpression" &&
        /Page$/.test(name) &&
        page.parent?.type === "VariableDeclarator" &&
        page.parent.parent.type === "VariableDeclaration" &&
        page.parent.parent.kind === "const";
      if (!validShape) {
        context.report({ node: exported ?? program, messageId: "convention" });

        return;
      }
      const nodes = descendants(page);
      const intrinsicElements = nodes.filter(
        node => node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier" && /^[a-z]/.test(node.name.name)
      );
      const behavior = nodes.some(node => {
        return (
          node.type === "CallExpression" ||
          node.type === "IfStatement" ||
          node.type === "SwitchStatement" ||
          (node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" && /^on[A-Z]/.test(node.name.name))
        );
      });
      if (intrinsicElements.length > 10 || behavior) context.report({ node: page, messageId: "convention" });
    };

    return { "Program:exit": inspect };
  }
);

const sharedProps = rule(
  "Define readonly PageProps and LayoutProps with ReactNode children in types/App.types.ts beside app.",
  context => {
    const { filename: lintFilename } = context;

    if (!routeFile(lintFilename)) return {};

    const inspect = (program: Node) => {
      const filename = path.join(sourceRoot(lintFilename), "types/App.types.ts");
      const shared = readProgram(filename);
      const body = shared?.type === "Program" ? shared.body : [];
      const reactNames = new Set(
        body.flatMap(node => {
          if (node.type !== "ImportDeclaration" || node.source.value !== "react") return [];

          return node.specifiers
            .filter(item => {
              return (
                item.type === "ImportSpecifier" &&
                item.imported.type === "Identifier" &&
                item.imported.name === "ReactNode"
              );
            })
            .map(item => item.local.name);
        })
      );
      const valid = ["PageProps", "LayoutProps"].every(name => {
        const declaration = body
          .filter(node => node.type === "ExportNamedDeclaration")
          .map(unexport)
          .find(node => node.type === "TSTypeAliasDeclaration" && node.id.name === name);

        if (
          !declaration ||
          !shared ||
          !readonlyType(declaration, shared, filename, new Set(), settings(context).sourceAlias)
        ) {
          return false;
        }

        return descendants(declaration).some(node => {
          return (
            node.type === "TSPropertySignature" &&
            node.key.type === "Identifier" &&
            node.key.name === "children" &&
            !node.optional &&
            node.typeAnnotation?.typeAnnotation.type === "TSTypeReference" &&
            node.typeAnnotation.typeAnnotation.typeName.type === "Identifier" &&
            reactNames.has(node.typeAnnotation.typeAnnotation.typeName.name)
          );
        });
      });
      if (!valid) context.report({ node: program, messageId: "convention" });
    };

    return { Program: inspect };
  }
);

const routeProps = rule(
  "Use readonly route props extending the matching shared PageProps or LayoutProps from App.types.ts.",
  context => {
    const { filename: lintFilename } = context;

    if (!routeFile(lintFilename)) return {};

    const inspect = (program: Node) => {
      const expected = pageFile(lintFilename) ? "PageProps" : "LayoutProps";
      const sharedFile = path.join(sourceRoot(lintFilename), "types/App.types.ts");

      const extendsBase = (type: Node, typeProgram: Node, filename: string, seen = new Set<string>()): boolean => {
        const key = `${filename}:${type.start}`;

        if (seen.has(key)) return false;
        seen.add(key);
        for (const reference of descendants(type)) {
          const identifier =
            reference.type === "TSTypeReference"
              ? reference.typeName
              : reference.type === "TSInterfaceHeritage"
                ? reference.expression
                : undefined;
          if (identifier?.type !== "Identifier" || typeProgram.type !== "Program") continue;
          for (const statement of typeProgram.body) {
            if (statement.type !== "ImportDeclaration") continue;
            if (resolveSource(filename, statement.source.value, settings(context).sourceAlias) !== sharedFile) continue;

            if (
              statement.specifiers.some(item => {
                return (
                  item.type === "ImportSpecifier" &&
                  item.local.name === identifier.name &&
                  item.imported.type === "Identifier" &&
                  item.imported.name === expected
                );
              })
            ) {
              return true;
            }
          }
          const resolved = importedType(typeProgram, identifier.name, filename, settings(context).sourceAlias);

          if (resolved) {
            const { node: resolvedNode, program: resolvedProgram, filename: resolvedFile } = resolved;

            if (extendsBase(resolvedNode, resolvedProgram, resolvedFile, seen)) return true;
          }
        }

        return false;
      };

      for (const component of componentFunctions(program)) {
        if (
          component.type !== "ArrowFunctionExpression" &&
          component.type !== "FunctionDeclaration" &&
          component.type !== "FunctionExpression"
        ) {
          continue;
        }
        const parameter = component.params[0];
        if (!parameter) continue;
        if (parameter.type !== "Identifier" || parameter.name !== "props" || !parameter.typeAnnotation) {
          context.report({ node: parameter, messageId: "convention" });
          continue;
        }
        const annotation = parameter.typeAnnotation.typeAnnotation;
        const wrapped =
          annotation.type === "TSTypeReference" &&
          annotation.typeName.type === "Identifier" &&
          annotation.typeName.name === "Readonly";
        const inner = wrapped ? annotation.typeArguments?.params[0] : undefined;
        const redundant =
          !!inner && readonlyType(inner, program, lintFilename, new Set(), settings(context).sourceAlias);
        if (
          redundant ||
          !extendsBase(annotation, program, lintFilename) ||
          !readonlyType(annotation, program, lintFilename, new Set(), settings(context).sourceAlias)
        ) {
          context.report({ node: parameter, messageId: "convention" });
        }
      }
    };

    return { "Program:exit": inspect };
  }
);

const clientBoundary = rule(
  "Keep use client on components with direct client behavior; review this unnecessary boundary.",
  context => {
    const { filename: lintFilename } = context;

    if (isSupport(lintFilename) || pageFile(lintFilename)) return {};

    const inspect = (program: Node) => {
      if (program.type !== "Program") return;
      const directive = program.body.find(
        node => node.type === "ExpressionStatement" && node.directive === "use client"
      );

      if (!directive) return;
      const nodes = descendants(program);
      const client = nodes.some(node => {
        return (
          (node.type === "CallExpression" &&
            descendants(node.callee).some(child => {
              return (
                child.type === "Identifier" &&
                /^(use[A-Z]|createContext|createPortal|addEventListener)/.test(child.name)
              );
            })) ||
          (node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" && /^on[A-Z]/.test(node.name.name)) ||
          (node.type === "MemberExpression" &&
            node.object.type === "Identifier" &&
            ["window", "document", "localStorage", "navigator"].includes(node.object.name))
        );
      });
      if (!client) context.report({ node: directive, messageId: "convention" });
    };

    return { Program: inspect };
  }
);

const rules: Record<string, Rule> = {
  "server-page": serverPage,
  "page-metadata": metadata,
  "page-composition": pageComposition,
  "shared-route-props": sharedProps,
  "route-props": routeProps,
  "client-boundary": clientBoundary
};

export default rules;
