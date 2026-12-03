import ts from "typescript";
import { importPolicy, type RuntimeManifest } from "./manifest.ts";

export * from "./manifest.ts";

export * from "./derive.ts";

export * from "./pack.ts";

export const MAX_FILE_BYTES = 512 * 1024;

export const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

export interface Source {
  path: string;
  bytes: Buffer;
}

export interface Issue {
  path: string;
  code: string;
}

export function sourcePath(path: string): boolean {
  return (
    path.length <= 240 &&
    /^[a-zA-Z0-9_@+./-]+$/.test(path) &&
    path
      .split("/")
      .every(
        (p) =>
          p &&
          p !== "." &&
          p !== ".." &&
          !p.startsWith(".") &&
          !["node_modules", "android", "ios"].includes(p),
      )
  );
}

export function editablePath(path: string): boolean {
  return sourcePath(path) && /^src\/.+\.(tsx?|json)$/.test(path) && !path.endsWith(".d.ts");
}

const REFLECTION_NAMES = new Set(["constructor", "prototype", "__proto__"]);

/** Conservative source policy, not a JavaScript security sandbox. Execution stays in Docker. */
export function validateSources(
  files: Source[],
  baseline: Source[],
  shellApi = false,
  /** The parent's runtime manifest. Without one the legacy React / React Native policy applies. */
  manifest?: RuntimeManifest | null,
): Issue[] {
  const policy = importPolicy(manifest);
  const issues: Issue[] = [];
  const add = (path: string, code: string) => issues.push({ path, code });
  const paths = new Set<string>();
  let total = 0;

  if (files.length === 0 || files.length > 1000) {
    add("", "file_count_limit");
  }

  for (const file of files) {
    total += file.bytes.length;

    if (!sourcePath(file.path) || paths.has(file.path)) {
      add(file.path, "invalid_path");
      continue;
    }

    paths.add(file.path);

    if (file.bytes.length > MAX_FILE_BYTES) {
      add(file.path, "file_size_limit");
    }

    const seed = baseline.find((item) => item.path === file.path);

    if (!editablePath(file.path)) {
      if (!seed || !seed.bytes.equals(file.bytes)) {
        add(file.path, "protected_file_changed");
      }

      continue;
    }

    if (file.path.endsWith(".json")) {
      try {
        JSON.parse(file.bytes.toString("utf8"));
      } catch {
        add(file.path, "invalid_json");
      }

      continue;
    }

    const text = file.bytes.toString("utf8");

    if (!Buffer.from(text).equals(file.bytes) || text.includes("\0")) {
      add(file.path, "invalid_utf8");
    }

    // Compiler and lint suppression, and inline lint configuration: the checks apply to the code as written.
    if (
      /@ts-(?:ignore|nocheck|expect-error)|<reference\s|\beslint-(?:disable|enable|env)|\/\*\s*(?:eslint|global|globals|exported)\s/i.test(
        text,
      )
    ) {
      add(file.path, "compiler_escape");
    }

    const ast = ts.createSourceFile(
      file.path,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    function moduleAllowed(name: string, typeOnly: boolean) {
      if (policy.value.has(name)) {
        return true;
      }

      if (name === "@morph/shell-api") {
        return shellApi && typeOnly;
      }

      if (policy.typeOnly.has(name)) {
        return typeOnly;
      }

      if (!name.startsWith("./") && !name.startsWith("../")) {
        return false;
      }

      const parts = file.path.split("/").slice(0, -1);

      for (const part of name.split("/")) {
        if (part === "..") {
          parts.pop();
        } else if (part !== ".") {
          parts.push(part);
        }

        if (parts[0] !== "src") {
          return false;
        }
      }

      const resolved = parts.join("/");

      return [
        resolved,
        `${resolved}.ts`,
        `${resolved}.tsx`,
        `${resolved}.json`,
        `${resolved}/index.ts`,
        `${resolved}/index.tsx`,
      ].some((path) => files.some((f) => f.path === path));
    }

    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) {
          const name = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";

          const typeOnly = ts.isImportDeclaration(node)
            ? !!node.importClause?.isTypeOnly
            : node.isTypeOnly;

          if (!moduleAllowed(name, typeOnly)) {
            add(file.path, "import_not_allowed");
          }
        }
      }

      if (
        ts.isImportEqualsDeclaration(node) ||
        (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      ) {
        add(file.path, "dynamic_import_not_allowed");
      }

      if (
        ts.isIdentifier(node) &&
        [
          "eval",
          "Function",
          "require",
          "globalThis",
          "global",
          "window",
          "document",
          "fetch",
          "XMLHttpRequest",
          "WebSocket",
          "NativeModules",
          "TurboModuleRegistry",
          "__DEV__",
        ].includes(node.text)
      ) {
        add(file.path, "forbidden_runtime_access");
      }

      // Reflection and computed access reach Function/global objects without a denied identifier.
      if (
        (ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node)) &&
        ts.isIdentifier(node.name) &&
        REFLECTION_NAMES.has(node.name.text)
      ) {
        add(file.path, "forbidden_runtime_access");
      }

      if (
        ts.isElementAccessExpression(node) &&
        !ts.isNumericLiteral(node.argumentExpression) &&
        !ts.isIdentifier(node.argumentExpression)
      ) {
        add(file.path, "computed_access_not_allowed");
      }

      if (
        (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) &&
        REFLECTION_NAMES.has(node.text)
      ) {
        add(file.path, "forbidden_runtime_access");
      }

      if (
        ts.isImportClause(node) &&
        ts.isImportDeclaration(node.parent) &&
        ts.isStringLiteral(node.parent.moduleSpecifier) &&
        node.parent.moduleSpecifier.text === "react-native" &&
        !node.isTypeOnly &&
        (node.name || (node.namedBindings && ts.isNamespaceImport(node.namedBindings)))
      ) {
        // Namespace/default objects allow property lookups the identifier list cannot see.
        add(file.path, "namespace_import_not_allowed");
      }

      if (ts.isIdentifier(node) && node.text === "process") {
        const expression = node.parent.parent;

        if (expression?.getText(ast) !== "process.env.EXPO_PUBLIC_MORPH_TEST_CRASH") {
          add(file.path, "forbidden_process_access");
        }
      }

      ts.forEachChild(node, visit);
    }

    visit(ast);

    // The user app is evaluated when the shell loads it; module-scope control flow can
    // throw or hang before any error boundary exists.
    for (const statement of ast.statements) {
      if (
        ts.isThrowStatement(statement) ||
        ts.isIterationStatement(statement, false) ||
        ts.isTryStatement(statement) ||
        ts.isIfStatement(statement) ||
        ts.isSwitchStatement(statement) ||
        ts.isLabeledStatement(statement) ||
        ts.isBlock(statement)
      ) {
        add(file.path, "module_scope_control_flow");
      }
    }
  }

  if (total > MAX_SOURCE_BYTES) {
    add("", "source_size_limit");
  }

  for (const file of baseline) {
    if (!paths.has(file.path) && !editablePath(file.path)) {
      add(file.path, "protected_file_missing");
    }
  }

  if (!paths.has("src/App.tsx")) {
    add("src/App.tsx", "entry_missing");
  }

  return issues;
}
