import { binding, children, descendants, isFunction, multiline, rule, unexport, width } from "./shared.ts";
import type { Context, Node, Rule } from "./shared.ts";

const namedDefault = rule("Initialize a named local const, then use a separate export default statement.", context => {
  const { sourceCode, filename, report } = context;
  const { ast } = sourceCode;

  if (/\.d\.[cm]?ts$/.test(filename)) return {};

  const inspect = (node: Node) => {
    if (node.type === "ExportDefaultDeclaration") {
      const { declaration } = node;

      if (declaration.type === "TSInterfaceDeclaration") return;
      if (declaration.type === "Identifier") {
        const variable = binding(context, declaration, declaration.name);
        const definitions = variable?.defs ?? [];
        const constant = definitions.some(def => {
          return (
            def.node.type === "VariableDeclarator" &&
            def.node.init &&
            def.parent?.type === "VariableDeclaration" &&
            def.parent.kind === "const" &&
            !def.parent.declare &&
            def.node.end <= node.start &&
            ["Program", "ExportNamedDeclaration"].includes(def.parent.parent.type)
          );
        });
        const declarations = descendants(ast).filter(item => {
          return (
            (item.type === "TSTypeAliasDeclaration" || item.type === "TSInterfaceDeclaration") &&
            item.id.name === declaration.name
          );
        });
        const typeImport = definitions.some(def => {
          return (
            def.node.type.startsWith("Import") &&
            ((def.node as Node & { importKind?: string }).importKind === "type" ||
              (def.parent as (Node & { importKind?: string }) | null)?.importKind === "type")
          );
        });

        if (
          constant ||
          typeImport ||
          (declarations.length &&
            definitions.every(def => ["TSTypeAliasDeclaration", "TSInterfaceDeclaration"].includes(def.node.type)))
        ) {
          return;
        }
      }
      report({ node: declaration, messageId: "convention" });
    } else if (node.type === "ExportNamedDeclaration" && node.exportKind !== "type") {
      for (const specifier of node.specifiers) {
        if (specifier.type !== "ExportSpecifier" || specifier.exportKind === "type") continue;
        const name = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
        if (name !== "default") continue;
        const local = specifier.local;
        const typeOnly =
          !node.source &&
          local.type === "Identifier" &&
          (binding(context, local, local.name)?.defs ?? []).every(def => {
            return ["TSTypeAliasDeclaration", "TSInterfaceDeclaration"].includes(def.node.type);
          }) &&
          ast.body.some(item => {
            const declaration = unexport(item);

            return (
              (declaration.type === "TSTypeAliasDeclaration" || declaration.type === "TSInterfaceDeclaration") &&
              declaration.id.name === local.name
            );
          });
        if (!typeOnly) report({ node: specifier, messageId: "convention" });
      }
    } else if (node.type === "ExportAllDeclaration" && node.exportKind !== "type" && node.exported) {
      const name = node.exported.type === "Identifier" ? node.exported.name : node.exported.value;
      if (name === "default") report({ node, messageId: "convention" });
    }
  };

  return { ExportDefaultDeclaration: inspect, ExportNamedDeclaration: inspect, ExportAllDeclaration: inspect };
});

const separated = (node: Node): boolean => {
  const declaration = unexport(node);

  if (
    [
      "FunctionDeclaration",
      "ClassDeclaration",
      "TSTypeAliasDeclaration",
      "TSInterfaceDeclaration",
      "TSEnumDeclaration"
    ].includes(declaration.type)
  ) {
    return true;
  }

  return declaration.type === "VariableDeclaration" && declaration.declarations.some(item => isFunction(item.init));
};

const blankLines = rule(
  "Leave exactly one blank line before exports/returns and around function or type declarations.",
  context => {
    const { sourceCode, report } = context;

    const inspect = (node: Node) => {
      const body =
        node.type === "Program" || node.type === "BlockStatement"
          ? node.body
          : node.type === "SwitchCase"
            ? node.consequent
            : [];
      for (let index = 1; index < body.length; index++) {
        const previous = body[index - 1]!;
        const current = body[index]!;
        const guard = current.type === "IfStatement" && current.consequent.type === "ReturnStatement";
        if (
          !separated(previous) &&
          !separated(current) &&
          !current.type.startsWith("Export") &&
          current.type !== "ReturnStatement" &&
          !guard
        ) {
          continue;
        }
        const { end: previousEnd } = previous;
        const comments = sourceCode.getCommentsBefore(current).filter(comment => comment.start >= previousEnd);
        const target = comments.find(comment => comment.loc.start.line > previous.loc.end.line) ?? current;
        const { start: targetStart } = target;
        const gap = sourceCode.text.slice(previousEnd, targetStart);
        if (!/^\s*$/.test(gap) || gap.split("\n").length === 3) continue;
        const indent = " ".repeat(target.loc.start.column);

        const fix = (fixer: Parameters<NonNullable<Parameters<Context["report"]>[0]["fix"]>>[0]) => {
          return fixer.replaceTextRange([previousEnd, targetStart], `\n\n${indent}`);
        };

        report({ node: current, messageId: "convention", fix });
      }
    };

    return { Program: inspect, BlockStatement: inspect, SwitchCase: inspect };
  },
  true
);

const declarationOrder = rule(
  "Move independent data declarations before functions; preserve initialization dependencies.",
  context => {
    const inspect = (node: Node) => {
      const body = node.type === "Program" || node.type === "BlockStatement" ? node.body : [];
      const functionNames = new Set<string>();
      for (const item of body) {
        const declaration = unexport(item);
        if (declaration.type === "FunctionDeclaration" && declaration.id) functionNames.add(declaration.id.name);
        if (declaration.type !== "VariableDeclaration") continue;
        for (const entry of declaration.declarations) {
          if (isFunction(entry.init)) {
            if (entry.id.type === "Identifier") functionNames.add(entry.id.name);
            continue;
          }
          if (!functionNames.size || !entry.init) continue;
          // Calls/member reads may depend on earlier work or getters. Do not prescribe reordering them.
          const nodes = descendants(entry.init);
          if (
            nodes.some(child => {
              return [
                "CallExpression",
                "NewExpression",
                "AwaitExpression",
                "MemberExpression",
                "AssignmentExpression"
              ].includes(child.type);
            })
          ) {
            continue;
          }
          if (nodes.some(child => child.type === "Identifier" && functionNames.has(child.name))) continue;
          // A declaration referring to an earlier binding may depend transitively on a function.
          if (
            nodes.some(child => {
              return (
                child.type === "Identifier" &&
                binding(context, child, child.name)?.defs.some(def => def.node.end < entry.start)
              );
            })
          ) {
            continue;
          }
          context.report({ node: entry, messageId: "convention" });
        }
      }
    };

    return { Program: inspect, BlockStatement: inspect };
  }
);

const longStrings = rule(
  "Extract this long inline string into a descriptive local const without changing evaluation order.",
  context => {
    const { sourceCode, report } = context;

    const inspect = (node: Node) => {
      if (node.type === "Literal" && typeof node.value !== "string") return;
      const { parent } = node;

      if (
        !parent ||
        [
          "ImportDeclaration",
          "ExportNamedDeclaration",
          "TSLiteralType",
          "ExpressionStatement",
          "TemplateLiteral"
        ].includes(parent.type)
      ) {
        return;
      }

      if (parent.type === "VariableDeclarator" && parent.init === node) return;

      if (parent.type === "Property" && parent.key === node && !parent.computed) return;
      const lines = sourceCode.lines.slice(node.loc.start.line - 1, node.loc.end.line);
      if (lines.some(line => line.length > width(context))) report({ node, messageId: "convention" });
    };

    return { Literal: inspect, TemplateLiteral: inspect };
  }
);

const compactLayout = rule(
  "Keep this object or type on one line when it fits the configured formatter width.",
  context => {
    const { sourceCode, report } = context;

    const inspect = (node: Node) => {
      if (!multiline(node) || sourceCode.getCommentsInside(node).length) return;
      const tokens = sourceCode.getTokens(node);

      if (tokens.some(token => token.loc.start.line !== token.loc.end.line)) return;
      const { start: nodeStart, loc } = node;
      const { lines, text: sourceText } = sourceCode;
      const { start: startLocation, end: endLocation } = loc;
      const text = sourceCode.getText(node);
      // Only replace inter-token newlines; literal contents are left intact.
      let compact = text;
      for (let i = tokens.length - 1; i > 0; i--) {
        const previous = tokens[i - 1]!;
        const current = tokens[i]!;
        const { end: previousEnd } = previous;
        const { start: currentStart } = current;
        const gap = sourceText.slice(previousEnd, currentStart);
        if (!gap.includes("\n")) continue;
        compact = compact.slice(0, previousEnd - nodeStart) + " " + compact.slice(currentStart - nodeStart);
      }
      const { line: startLine, column: startColumn } = startLocation;
      const { line: endLine, column: endColumn } = endLocation;
      const prefix = lines[startLine - 1]!.slice(0, startColumn);
      const suffix = lines[endLine - 1]!.slice(endColumn);

      if ((prefix + compact + suffix).length > width(context)) return;

      if (descendants(node).some(child => isFunction(child) && multiline(child))) return;

      const fix = (fixer: Parameters<NonNullable<Parameters<Context["report"]>[0]["fix"]>>[0]) => {
        return fixer.replaceText(node, compact);
      };

      report({ node, messageId: "convention", fix });
    };

    return { ObjectExpression: inspect, TSTypeLiteral: inspect };
  },
  true
);

const objectParameters = rule(
  "Accept the object parameter by name and destructure it inside the function body.",
  context => {
    const inspect = (node: Node) => {
      if (
        node.type !== "ArrowFunctionExpression" &&
        node.type !== "FunctionExpression" &&
        node.type !== "FunctionDeclaration"
      ) {
        return;
      }
      for (const parameter of node.params) {
        const pattern = parameter.type === "AssignmentPattern" ? parameter.left : parameter;
        if (pattern.type === "ObjectPattern") context.report({ node: pattern, messageId: "convention" });
      }
    };

    return { ArrowFunctionExpression: inspect, FunctionExpression: inspect, FunctionDeclaration: inspect };
  }
);

const repeatedAccess = rule(
  "Consider destructuring repeated reads here; preserve getters, receivers, and live values.",
  context => {
    const groups = new Map<unknown, Map<string, Node[]>>();
    const narrowed = new Set<unknown>();

    const inspect = (node: Node) => {
      if (
        node.type !== "MemberExpression" ||
        node.computed ||
        node.optional ||
        node.object.type !== "Identifier" ||
        node.property.type !== "Identifier"
      ) {
        return;
      }
      const { parent, object, property } = node;

      if (parent.type === "CallExpression" && parent.callee === node) return;

      if (["AssignmentExpression", "UpdateExpression", "UnaryExpression"].includes(parent.type)) return;
      const variable = binding(context, object, object.name);
      let expression: Node = node;
      while (["MemberExpression", "TSAsExpression", "TSNonNullExpression"].includes(expression.parent?.type ?? "")) {
        expression = expression.parent!;
      }
      const usage = expression.parent;
      if (
        (usage?.type === "BinaryExpression" &&
          ["===", "!==", "==", "!=", "in", "instanceof"].includes(usage.operator)) ||
        usage?.type === "SwitchStatement" ||
        (usage?.type === "IfStatement" && usage.test === expression)
      ) {
        narrowed.add(variable);
      }

      if (!variable || variable.references.some(reference => reference.isWrite() && !reference.init)) return;
      const properties = groups.get(variable) ?? new Map<string, Node[]>();
      const { name } = property;
      const uses = properties.get(name) ?? [];
      uses.push(node);
      properties.set(name, uses);
      groups.set(variable, properties);
    };

    const finish = () => {
      for (const [variable, properties] of groups) {
        if (narrowed.has(variable)) continue;
        const uses = [...properties.values()].flat().sort((a, b) => a.start - b.start);
        if (uses.length > 1) context.report({ node: uses[1]!, messageId: "convention" });
      }
    };

    return { MemberExpression: inspect, "Program:exit": finish };
  }
);

const destructuringWidth = rule(
  "Split long destructuring declarations; keep a rest binding only when its remainder is used.",
  context => {
    const { sourceCode, report } = context;

    const inspect = (node: Node) => {
      if (node.type !== "ObjectPattern" || node.parent.type !== "VariableDeclarator") return;
      const { parent } = node;

      if (node.properties.length < 2) return;
      const compact = sourceCode.getText(parent).replace(/\s*\n\s*/g, " ");
      if (node.loc.start.column + compact.length + 1 > width(context)) report({ node, messageId: "convention" });
      for (const property of node.properties) {
        if (property.type !== "RestElement" || property.argument.type !== "Identifier") continue;
        const variable = binding(context, property.argument, property.argument.name);
        if (variable && !variable.references.some(reference => reference.isRead())) {
          report({ node: property, messageId: "convention" });
        }
      }
    };

    return { ObjectPattern: inspect };
  }
);

const guardClauses = rule(
  "Invert this trailing conditional into an early guard, preserving return behavior.",
  context => {
    const inspect = (node: Node) => {
      if (node.type !== "IfStatement" || node.alternate || node.consequent.type !== "BlockStatement") return;

      if (node.parent.type !== "BlockStatement" || !isFunction(node.parent.parent)) return;
      const { body } = node.parent;

      if (body.at(-1) !== node || node.consequent.body.length === 0) return;
      const last = node.consequent.body.at(-1)!;

      if (last.type === "ReturnStatement" || last.type === "ThrowStatement") return;
      const { sourceCode, report } = context;
      const { consequent, test } = node;
      const simple =
        !sourceCode.getCommentsInside(node).length &&
        consequent.body.every(statement => statement.type === "ExpressionStatement");
      const fix = simple
        ? (fixer: Parameters<NonNullable<Parameters<Context["report"]>[0]["fix"]>>[0]) => {
            const { start, end } = consequent;
            const work = sourceCode.text.slice(start + 1, end - 1);

            return fixer.replaceText(node, `if (!(${sourceCode.getText(test)})) return;\n${work}`);
          }
        : undefined;
      report({ node, messageId: "convention", fix });
    };

    return { IfStatement: inspect };
  },
  true
);

const conditionalBraces = rule(
  "Use braces when a conditional or its body spans multiple lines.",
  context => {
    const { sourceCode, report } = context;

    const inspect = (node: Node) => {
      if (node.type !== "IfStatement") return;
      for (const body of [node.consequent, node.alternate]) {
        if (!body || body.type === "BlockStatement" || body.type === "IfStatement") continue;
        // Native curly owns multiline bodies and branches starting after the closing token.
        const previousToken = sourceCode.getTokenBefore(body);
        if (multiline(body) || previousToken?.loc.end.line !== body.loc.start.line) continue;
        const multilineBranch = body === node.consequent ? node.loc.start.line !== body.loc.end.line : multiline(body);
        const overlong = sourceCode.lines[body.loc.start.line - 1]!.length > width(context);
        if (!multilineBranch && !overlong) continue;

        const fix = (fixer: Parameters<NonNullable<Parameters<Context["report"]>[0]["fix"]>>[0]) => {
          return [fixer.insertTextBefore(body, "{ "), fixer.insertTextAfter(body, " }")];
        };

        report({ node: body, messageId: "convention", fix });
      }
    };

    return { IfStatement: inspect };
  },
  true
);

const multilineFunctions = rule(
  "Give multiline arrow functions an explicit block body and return.",
  context => {
    const inspect = (node: Node) => {
      if (node.type !== "ArrowFunctionExpression" || node.body.type === "BlockStatement" || !multiline(node)) return;
      const { sourceCode, report } = context;
      const tokens = sourceCode.getTokens(node);
      const arrow = tokens.find(token => token.value === "=>");

      if (!arrow) return;
      const { end: arrowEnd } = arrow;
      const expression = sourceCode.text.slice(arrowEnd, node.end).trim();

      const fix = (fixer: Parameters<NonNullable<Parameters<Context["report"]>[0]["fix"]>>[0]) => {
        return fixer.replaceTextRange(
          [arrowEnd, node.end],
          ` {
return (
${expression}
);
}`
        );
      };

      report({ node, messageId: "convention", fix });
    };

    return { ArrowFunctionExpression: inspect };
  },
  true
);

const objectFunctions = rule(
  "Extract multiline object functions into a local function, preserving receiver behavior.",
  context => {
    const inspect = (node: Node) => {
      if (!(node.type === "Property" && isFunction(node.value) && multiline(node))) return;

      context.report({ node, messageId: "convention" });
    };

    return { Property: inspect };
  }
);

const rules: Record<string, Rule> = {
  "named-default-const": namedDefault,
  "blank-lines": blankLines,
  "declaration-order": declarationOrder,
  "long-inline-strings": longStrings,
  "compact-layout": compactLayout,
  "object-parameters": objectParameters,
  "repeated-property-access": repeatedAccess,
  "destructuring-width": destructuringWidth,
  "guard-clauses": guardClauses,
  "conditional-braces": conditionalBraces,
  "multiline-functions": multilineFunctions,
  "object-functions": objectFunctions
};

export default rules;
