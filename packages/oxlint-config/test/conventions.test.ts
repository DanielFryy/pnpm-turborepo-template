import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { RuleTester } from "oxlint/plugins-dev";

import plugin from "../conventions.ts";
import { readProgram } from "../conventions/shared.ts";

const { rules } = plugin;
const directory = mkdtempSync(path.join(tmpdir(), "conventions-"));
const component = path.join(directory, "src/components/Card/Card.tsx");
const page = path.join(directory, "src/app/page.tsx");
const layout = path.join(directory, "src/app/layout.tsx");
const helpers = path.join(directory, "src/components/Card/Card.helpers.ts");
const props =
  "import type { CardProps as Props } from './Card.types'; const Card = (props: Props) => <div>{props.title}</div>; export default Card;";
const metadata = "import type { Metadata } from 'next'; export const metadata: Metadata = {title: 'Home'};";
const mergedClassNameSource =
  "import {twMerge} from 'tailwind-merge'; const Card = props => { const {className} = props; return <div className={twMerge('base', className)} />; };";
const readonlyLayoutSource =
  "import type { LayoutProps as Props } from '@/types/App.types'; const RootLayout = (props: Props) => <html>{props.children}</html>; export default RootLayout;";
const clientStateSource =
  "'use client'; import {useState} from 'react'; const Card = () => { const [value] = useState(0); return <div>{value}</div>; };";
const sharedRouteTypesSource =
  "import type { ReactNode } from 'react'; export type PageProps = Readonly<{children: ReactNode}>; export type LayoutProps = Readonly<{children: ReactNode}>;";

const cases: Record<string, { valid: string[]; invalid: string; output?: string; count?: number }> = {
  "named-default-const": {
    valid: [
      "const value = 1; export default value;",
      "const {value} = source; export default value;",
      "type Props = {}; export default Props;",
      "import type Props from './types'; export default Props;"
    ],
    invalid: "let value = 1; export default value;"
  },
  "blank-lines": {
    valid: ["const value = 1;\n\nexport default value;"],
    invalid: "const value = 1;\nexport default value;",
    output: "const value = 1;\n\nexport default value;"
  },
  "declaration-order": {
    valid: ["const value = 1; const run = () => value;", "const run = () => 1; const value = run();"],
    invalid: "const run = () => 1; const value = 2;"
  },
  "long-inline-strings": {
    valid: [`const label = '${"x".repeat(130)}'; consume(label);`],
    invalid: `consume('${"x".repeat(130)}');`
  },
  "compact-layout": {
    valid: ["const data = { value: 1 };", "const data = {\n// keep this comment\nvalue: 1\n};"],
    invalid: "const data = {\nvalue: 1\n};",
    output: "const data = { value: 1 };"
  },
  "object-parameters": {
    valid: ["const run = options => { const {value} = options; return value; };"],
    invalid: "const run = ({value}) => value;"
  },
  "single-object-parameter": {
    valid: ["const format = (params: FormatParams) => params.name;", "items.map((item, index) => item + index);"],
    invalid: "function format(name: string, prefix = '') { return prefix + name; }"
  },
  "named-parameter-types": {
    valid: ["const read = (config: Readonly<Config>) => config.name;"],
    invalid: "const read = (config: Readonly<{name: string}>) => config.name;"
  },
  "no-nested-ternary": {
    valid: ["const label = ok ? 'yes' : 'no';", "const view = a ? <A/> : <B/>;"],
    invalid: "const view = ok ? <Card>{open ? 'open' : 'closed'}</Card> : null;"
  },
  "dependency-wiring": {
    valid: [
      "function registerApp() { const db = createDb(); const app = createApp({ db }); return app; }",
      "const label = format(trim(input));"
    ],
    invalid: "const registerApp = () => createApp({ db: createDb() });",
    count: 2
  },
  "repeated-property-access": {
    valid: [
      "const run = obj => { obj.run(); obj.run(); };",
      "const run = obj => { obj.value = 2; return obj.value; };"
    ],
    invalid: "const run = obj => obj.first + obj.second;"
  },
  "destructuring-width": { valid: ["const {value} = obj;"], invalid: "const {value, ...rest} = obj;" },
  "guard-clauses": {
    valid: ["const run = ok => { if (ok) { return 1; } };"],
    invalid: "const run = ok => { if (ok) { consume(); } };",
    output: "const run = ok => { if (!(ok)) return;\n consume();  };"
  },
  "conditional-braces": {
    valid: ["if (ok) consume();"],
    invalid: "if (\n ok\n) consume();",
    output: "if (\n ok\n) { consume(); }"
  },
  "multiline-functions": {
    valid: ["const run = value => value;"],
    invalid: "const run = value =>\n value + 1;",
    output: "const run = value => {\nreturn (\nvalue + 1\n);\n};"
  },
  "object-functions": {
    valid: ["const object = { run: () => 1 };"],
    invalid: "const object = { run: () => {\n return 1;\n} };"
  },
  "component-shape": {
    valid: ["const Card = () => <div />; export default Card;"],
    invalid: "function Card() { return <div />; } export default Card;"
  },
  "component-files": {
    valid: ["const Card = () => <div />; export default Card;"],
    invalid: "type Data = {}; const Card = () => <div />; export default Card;"
  },
  "component-props": {
    valid: [props, "const Card = () => <div />; export default Card;"],
    invalid: props.replace("props: Props", "props: Readonly<Props>")
  },
  "component-render-test": {
    valid: ["const Card = () => <div />; export default Card;"],
    invalid: "const Missing = () => <div />; export default Missing;"
  },
  "component-imports": {
    valid: ["import type { CardProps } from './Card.types';"],
    invalid: "import type { CardProps } from '@/components/Card/Card.types';"
  },
  "pure-helpers": {
    valid: ["// Card helper functions and data\nexport const add = value => value + 1;"],
    invalid: "export const load = () => fetch('/api');"
  },
  "jsx-handlers": {
    valid: [
      "const Card = props => <button onClick={props.onClick} />;",
      "const Card = () => { const saveClickHandler = () => save(); return <button onClick={saveClickHandler} />; };"
    ],
    invalid: "const Card = () => { const save = () => {}; return <button onClick={save} />; };"
  },
  "conditional-jsx": {
    valid: ["const Card = () => <>{ok ? <div/> : null}</>;"],
    invalid: "const Card = () => <>{ok && <div/>}</>;"
  },
  "tailwind-classname": {
    valid: [mergedClassNameSource],
    invalid: "const Card = props => { const {className} = props; return <div className={className} />; };"
  },
  "jsx-prop-spreads": {
    valid: ["const Card = props => <Child {...props} value={props.value + 1} />;"],
    invalid: "const Card = props => <Child {...props} value={props.value} />;"
  },
  "component-length": {
    valid: ["const Card = () => <div/>;"],
    invalid: `const Card = () => <div>\n${"<span />\n".repeat(150)}</div>;`
  },
  "server-page": {
    valid: ["const HomePage = () => <div/>; export default HomePage;"],
    invalid: "'use client'; const HomePage = () => <div/>; export default HomePage;"
  },
  "page-metadata": { valid: [metadata], invalid: "export const metadata = {title:'Home'};" },
  "page-composition": {
    valid: ["const HomePage = () => <Feature/>; export default HomePage;"],
    invalid: "const Home = () => <Feature/>; export default Home;"
  },
  "shared-route-props": {
    valid: ["const HomePage = () => <Feature/>; export default HomePage;"],
    invalid: "const HomePage = () => <Feature/>; export default HomePage;"
  },
  "route-props": {
    valid: [readonlyLayoutSource],
    invalid:
      "const RootLayout = (props: { children: string }) => <html>{props.children}</html>; export default RootLayout;"
  },
  "client-boundary": { valid: [clientStateSource], invalid: "'use client'; const Card = () => <div/>;" }
};

RuleTester.describe = describe;
RuleTester.it = it;
for (const folder of [path.dirname(component), path.dirname(page), path.join(directory, "src/types")]) {
  mkdirSync(folder, { recursive: true });
}
writeFileSync(component.replace(".tsx", ".types.ts"), "export type CardProps = Readonly<{title: string}>;");
writeFileSync(
  component.replace(".tsx", ".test.tsx"),
  "import Card from './Card'; import {render} from 'setupTests'; it('renders', () => render(<Card title='Card'/>));"
);
writeFileSync(path.join(directory, "src/types/App.types.ts"), sharedRouteTypesSource);
after(() => rmSync(directory, { recursive: true, force: true }));

const fixtureFiles: Record<string, string> = {
  "pure-helpers": helpers,
  "route-props": layout,
  "server-page": page,
  "page-metadata": page,
  "page-composition": page,
  "shared-route-props": page
};
const invalidFiles: Record<string, string> = {
  "component-render-test": path.join(directory, "src/components/Missing/Missing.tsx"),
  "shared-route-props": path.join(directory, "other/app/page.tsx")
};

for (const [name, entry] of Object.entries(cases)) {
  const { valid, invalid, count, output } = entry;
  const filename = fixtureFiles[name] ?? component;
  const invalidFilename = invalidFiles[name] ?? filename;
  const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });
  tester.run(`conventions/${name}`, rules[name]!, {
    valid: valid.map(code => {
      return { code, filename, settings: { conventions: { printWidth: 120, sourceAlias: "@/", tailwind: true } } };
    }),
    invalid: [
      {
        code: invalid,
        filename: invalidFilename,
        settings: { conventions: { printWidth: 120, sourceAlias: "@/", tailwind: true } },
        errors: Array.from({ length: count ?? 1 }, () => ({ messageId: "convention" })),
        output: output ?? null
      }
    ]
  });
}

it("registers every convention with a positive and negative regression case", () => {
  assert.deepEqual(Object.keys(rules).sort(), Object.keys(cases).sort());
});

it("reports Unicode positions and leaves behavior-sensitive violations unchanged", () => {
  const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
  tester.run("conventions/named-default-const", rules["named-default-const"]!, {
    valid: [],
    invalid: [
      {
        code: "// 🦀 café\r\nlet value = '你好';\r\nexport default value;",
        errors: [{ messageId: "convention", line: 3, column: 15, endLine: 3, endColumn: 20 }],
        output: null
      }
    ]
  });
});

const redundantRouteProps =
  "import type { LayoutProps as Props } from '@/types/App.types'; const RootLayout = (props: Readonly<Props>) => <html>{props.children}</html>; export default RootLayout;";

const edgeTester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });
const diagnostic = { messageId: "convention" };
const invalidExportCases = [
  "import value from 'pkg'; export default value;",
  "export default function Example() { return <div />; }",
  "export default class Example {}",
  "export default defineConfig({});",
  "const value = 1; export { value as default };",
  "export { value as default } from 'pkg';",
  "export * as default from 'pkg';",
  "export default value; const value = 1;",
  "{ const value = 1; } export default value;",
  "interface value {} let value = 1; export default value;"
];

edgeTester.run("callbacks and externally defined signatures", rules["single-object-parameter"]!, {
  valid: [
    "function mapItem(item, index) { return item + index; } items.map(mapItem);",
    "const onChange = (event, value) => save(value); const input = <Input onChange={onChange}/>;",
    "const fn: typeof libraryFn = (a, b) => libraryFn(a, b);",
    "function read(this: Context, value: string) { return value; }",
    "new Promise((resolve, reject) => run(resolve, reject));",
    "class Example extends Base { override save(id, data) {} }"
  ],
  invalid: [
    "const sum = (a, b) => a + b;",
    "const sum = function(a, b) { return a + b; };",
    "class Example { save(id, data) {} }",
    "function format(this: Context, a: string, b?: string) {}"
  ].map(code => ({ code, errors: [diagnostic], output: null }))
});

edgeTester.run("parameter types and defaults", rules["named-parameter-types"]!, {
  valid: [
    "function run(params: Params = {}) { return { ok: true }; }",
    "const run = (value: string): { value: string } => ({ value });",
    "function run(value = { name: 'test' }) {}"
  ],
  invalid: [
    "function run(params: { name?: string } = {}) {}",
    "class Example { constructor(private config: Readonly<{ name: string }>) {} }",
    "const run = (params: Partial<Readonly<{ name: string }>> | undefined) => params;"
  ].map(code => ({ code, errors: [diagnostic], output: null }))
});

edgeTester.run("ternaries inside conditions, branches and JSX", rules["no-nested-ternary"]!, {
  valid: ["const results = [a ? b : c, d ? e : f];", "const fn = ok ? () => a ? b : c : fallback;"],
  invalid: [
    "const value = (a ? b : c) ? d : e;",
    "const value = a ? b ? c : d : e;",
    "const value = a ? b : c ? d : e;",
    "const value = a ? b : format(c ? d : e);",
    "const view = a ? <Card value={b ? c : d}/> : null;"
  ].map(code => ({ code, errors: [diagnostic], output: null }))
});

edgeTester.run("ordered factory bindings and shorthand", rules["dependency-wiring"]!, {
  valid: [
    "const registerApp = async () => { const app = await setup.createApp(); return app; };",
    "const registerApp = () => { const app = createApp({ database: db }); return app; };",
    "const registerApp = () => { const app = createApp({ load: () => createDb() }); return app; };",
    "const format = () => render(lookup(item));"
  ],
  invalid: [
    "function registerApp() { return createApp(); }",
    "const registerApp = async () => await factories.createApp();",
    "function wireApp() { let app = buildApp(); return app; }",
    "const app = createApp(makeDb());",
    "function registerApp() { const db = createDb(); return { db }; }",
    "function start() { const db = createDb(); return createApp({ db }); }",
    "function registerApp() { const app = createApp({ db: db }); return app; }",
    "function registerApp() { const app = createApp({ db }); const db = createDb(); return app; }"
  ].map(code => ({ code, errors: [diagnostic], output: null }))
});

edgeTester.run("named exports, types, and scopes", rules["named-default-const"]!, {
  valid: [
    "const value = 1; export default ((value));",
    "export const value = 1; export default value;",
    "type Props = {}; export { Props as default };",
    "export type { Props as default } from './types';",
    { code: "declare const value: string; export default value;", filename: "types.d.ts" }
  ],
  invalid: invalidExportCases.map(code => ({ code, errors: [diagnostic], output: null }))
});

edgeTester.run("narrowing, receivers, and callback reads", rules["repeated-property-access"]!, {
  valid: [
    "const run = value => { if (value.kind === 'a') return value.kind; };",
    "const run = obj => { obj.work(); return obj.work(); };",
    "const run = obj => { const value = obj.name; obj = other; return obj.name; };"
  ],
  invalid: [
    { code: "const run = obj => { consume(obj.name); return () => obj.name; };", errors: [diagnostic], output: null }
  ]
});

edgeTester.run("comments and unchanged string contents", rules["compact-layout"]!, {
  valid: ["const data = {\n// keep comment\nvalue: 'a  b'\n};"],
  invalid: [
    { code: "const data = {\nvalue: 'a  b'\n};", errors: [diagnostic], output: "const data = { value: 'a  b' };" }
  ]
});

edgeTester.run("arrow comments survive safe fixes", rules["multiline-functions"]!, {
  valid: [],
  invalid: [
    {
      code: "const value = () =>\n// keep\n1;",
      errors: [diagnostic],
      output: "const value = () => {\nreturn (\n// keep\n1\n);\n};"
    }
  ]
});

edgeTester.run("received handlers and inline callback boundaries", rules["jsx-handlers"]!, {
  valid: [
    "const Card = props => { const {handleClick} = props; return <button onClick={handleClick}/>; };",
    "const Card = () => <button onClick={() => save()}/>;"
  ],
  invalid: [{ code: "const Card = () => <button onClick={() => {\nsave();\n}}/>;", errors: [diagnostic], output: null }]
});

edgeTester.run("readonly route bases are not wrapped twice", rules["route-props"]!, {
  valid: [],
  invalid: [{ code: redundantRouteProps, filename: layout, errors: [diagnostic], output: null }]
});

edgeTester.run("native styling is unaffected", rules["tailwind-classname"]!, {
  valid: [
    { code: "const Card = props => <View style={props.style}/>;", settings: { conventions: { tailwind: false } } }
  ],
  invalid: []
});

it("reads changed companion files and fails visibly on malformed ones", () => {
  const filename = path.join(directory, "peer.ts");
  writeFileSync(filename, "export type Props = Readonly<{ value: string }>;");
  assert.equal(readProgram(filename)?.type, "Program");
  writeFileSync(filename, "export type Props = {");
  assert.throws(() => readProgram(filename), /Cannot validate companion file/);
  rmSync(filename);
  assert.equal(readProgram(filename), undefined);
});

it("loads conventions in every workspace and respects disable comments without rewriting mutable exports", () => {
  const repository = fileURLToPath(new URL("../../../", import.meta.url));
  const cli = path.join(repository, "node_modules/oxlint/bin/oxlint");
  const code = "let value = 1;\nvalue++;\n\nexport default value;\n";
  for (const workspace of [".", "apps/web", "apps/docs", "packages/ui"]) {
    const folder = mkdtempSync(path.join(repository, workspace, "conventions-fixture-"));
    const filename = path.join(folder, "fixture.ts");
    try {
      writeFileSync(filename, code);
      const args = [cli, filename, "--fix", "--format", "json", "--max-warnings", "0"];
      const result = spawnSync(process.execPath, args, { cwd: repository, encoding: "utf8" });
      const { status, stdout, stderr } = result;
      const { diagnostics }: { diagnostics: { code: string }[] } = JSON.parse(stdout);
      assert.equal(status, 1, stdout + stderr);
      assert.deepEqual(
        diagnostics.map(item => item.code),
        ["conventions(named-default-const)"]
      );
      assert.equal(readFileSync(filename, "utf8"), code);
      const suppressed = code.replace(
        "export default",
        "// oxlint-disable-next-line conventions/named-default-const\nexport default"
      );
      writeFileSync(filename, suppressed);
      const second = spawnSync(process.execPath, args, { cwd: repository, encoding: "utf8" });
      const { status: secondStatus, stdout: secondOutput, stderr: secondError } = second;
      assert.equal(secondStatus, 0, secondOutput + secondError);
      assert.equal(readFileSync(filename, "utf8"), suppressed);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

it("keeps fixes stable after Oxfmt without a custom rewrite loop", () => {
  const repository = fileURLToPath(new URL("../../../", import.meta.url));
  const lint = path.join(repository, "node_modules/oxlint/bin/oxlint");
  const format = path.join(repository, "node_modules/oxfmt/bin/oxfmt");
  const filename = path.join(directory, "pipeline.ts");
  const config = path.join(repository, "packages/oxlint-config/base.ts");
  const code = "const view = (\n value\n) =>\n ({ value });\n\nexport default view;\n";
  writeFileSync(filename, code);
  const args = [lint, filename, "--config", config, "--fix", "--max-warnings", "0"];
  const first = spawnSync(process.execPath, args, { cwd: repository, encoding: "utf8" });
  const { status: firstStatus, stdout: firstOutput, stderr: firstError } = first;
  assert.equal(firstStatus, 0, firstOutput + firstError);
  const formatted = spawnSync(process.execPath, [format, "--stdin-filepath", "pipeline.ts"], {
    cwd: repository,
    encoding: "utf8",
    input: readFileSync(filename, "utf8")
  });
  const { status: formatStatus, stderr: formatError, stdout: formattedSource } = formatted;
  assert.equal(formatStatus, 0, formatError);
  writeFileSync(filename, formattedSource);
  const second = spawnSync(process.execPath, args, { cwd: repository, encoding: "utf8" });
  const { status: secondStatus, stdout: secondOutput, stderr: secondError } = second;
  assert.equal(secondStatus, 0, secondOutput + secondError);
  assert.equal(readFileSync(filename, "utf8"), formattedSource);
});

const aliasFolder = path.join(directory, "src/components/AliasCard");
const aliasFilename = path.join(aliasFolder, "AliasCard.tsx");
const aliasPropsSource = "type Complete = Readonly<{title: string}>; export type AliasCardProps = Complete;";
const aliasComponentSource =
  "import type {AliasCardProps as Props} from '~/components/AliasCard/AliasCard.types'; const AliasCard = (props: Props) => <div>{props.title}</div>; export default AliasCard;";
mkdirSync(aliasFolder, { recursive: true });
writeFileSync(path.join(aliasFolder, "AliasCard.types.ts"), aliasPropsSource);
edgeTester.run("configured aliases and readonly alias chains", rules["component-props"]!, {
  valid: [{ code: aliasComponentSource, filename: aliasFilename, settings: { conventions: { sourceAlias: "~/" } } }],
  invalid: [
    {
      code: aliasComponentSource.replace("props: Props", "props: Readonly<Props>"),
      filename: aliasFilename,
      settings: { conventions: { sourceAlias: "~/" } },
      errors: [diagnostic],
      output: null
    }
  ]
});
