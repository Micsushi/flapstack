import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

const caseNames = new Set(["it", "test", "specify"])
const readNames = new Set(["readFile", "readFileSync"])
const pathBuilders = new Set(["join", "resolve", "URL", "fileURLToPath"])
const sourcePath = /(?:^|[/\\])src(?:[/\\]|$)/

function visit(node, inspect) {
  inspect(node)
  ts.forEachChild(node, (child) => visit(child, inspect))
}

function nameOf(expression) {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return ""
}

function isCase(call) {
  let expression = call.expression
  if (["each", "for", "skipIf", "runIf", "extend"].includes(nameOf(expression))) return false
  if (ts.isCallExpression(expression)) expression = expression.expression
  if (ts.isTaggedTemplateExpression(expression)) expression = expression.tag
  while (ts.isPropertyAccessExpression(expression)) {
    if (expression.name.text === "test" && expression.expression.getText() === "t") return true
    expression = expression.expression
  }
  return ts.isIdentifier(expression) && caseNames.has(expression.text)
}

function inspectTest(test) {
  const source = ts.createSourceFile(test, readFileSync(test, "utf8"), ts.ScriptTarget.Latest, true)
  const readers = new Set(readNames)
  const bindings = new Map()
  const calls = []
  visit(source, (node) => {
    if (ts.isCallExpression(node)) calls.push(node)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      bindings.set(node.name.text, node.initializer)
    }
    if (
      ts.isImportDeclaration(node) &&
      /^(?:node:)?fs(?:\/promises)?$/.test(node.moduleSpecifier.text)
    ) {
      const imports = node.importClause?.namedBindings
      if (imports && ts.isNamedImports(imports)) {
        for (const item of imports.elements) {
          if (readNames.has((item.propertyName ?? item.name).text)) readers.add(item.name.text)
        }
      }
    }
  })

  visit(source, (node) => {
    const fn = ts.isFunctionDeclaration(node)
      ? node
      : ts.isVariableDeclaration(node) &&
          node.initializer &&
          (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ? node.initializer
        : undefined
    if (!fn?.body || !node.name || !ts.isIdentifier(node.name)) return
    const helper = node.name.text
    visit(fn.body, (child) => {
      if (ts.isCallExpression(child) && readers.has(nameOf(child.expression))) readers.add(helper)
    })
  })

  function refersToSource(expression, seen = new Set()) {
    if (ts.isStringLiteralLike(expression)) return sourcePath.test(expression.text)
    if (ts.isTemplateExpression(expression)) {
      return (
        sourcePath.test(expression.head.text) ||
        expression.templateSpans.some(
          ({ expression, literal }) =>
            sourcePath.test(literal.text) || refersToSource(expression, seen),
        )
      )
    }
    if (ts.isCallExpression(expression) || ts.isNewExpression(expression)) {
      return (
        pathBuilders.has(nameOf(expression.expression)) &&
        expression.arguments?.some((argument) => refersToSource(argument, seen))
      )
    }
    if (ts.isPropertyAccessExpression(expression)) return false
    if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
      const initializer = bindings.get(expression.text)
      if (initializer) {
        seen.add(expression.text)
        return refersToSource(initializer, seen)
      }
    }
    return Boolean(ts.forEachChild(expression, (child) => refersToSource(child, seen) || undefined))
  }

  const cases = calls.filter(isCase)
  return {
    definitions: cases.length,
    digest: createHash("sha256")
      .update(
        JSON.stringify(
          cases.map((call) => {
            const title = call.arguments[0]
            return [
              call.expression.getText().replaceAll("\r\n", "\n"),
              title && ts.isStringLiteralLike(title)
                ? title.text
                : title?.getText().replaceAll("\r\n", "\n"),
            ]
          }),
        ),
      )
      .digest("hex"),
    readsSource: calls.some(
      (call) =>
        readers.has(nameOf(call.expression)) &&
        call.arguments[0] &&
        refersToSource(call.arguments[0]),
    ),
  }
}

function testInventory(root) {
  const tests = path.join(root, "tests")
  const files = readdirSync(tests, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.test\.(?:tsx?|[mc]?js)$/.test(entry.name))
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    )
    .filter((file) => !file.startsWith("tests/quarantine/"))
    .sort()
  const sourceReaders = []
  const caseDigests = {}
  let definitions = 0
  for (const file of files) {
    const result = inspectTest(path.join(root, file))
    definitions += result.definitions
    caseDigests[file] = result.digest
    if (result.readsSource) sourceReaders.push(file)
  }
  return { files: files.length, definitions, sourceReaders, caseDigests }
}

export function permanentTestCaseDigests(root) {
  return testInventory(root).caseDigests
}

export function reportTestInventory(root, reports) {
  const { files, definitions, sourceReaders } = testInventory(root)
  const sourceLines = readdirSync(path.join(root, "src"), { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.(?:[cm]?[jt]sx?|css|html)$/.test(entry.name) &&
        !/\.(?:test|spec)\.|\.d\.[cm]?ts$/.test(entry.name),
    )
    .reduce((total, entry) => {
      const source = readFileSync(path.join(entry.parentPath, entry.name), "utf8")
      return total + (source ? source.replace(/\r?\n$/, "").split(/\r?\n/).length : 0)
    }, 0)
  const density = sourceLines ? ((definitions * 10_000) / sourceLines).toFixed(2) : "unavailable"
  const vitestCases =
    reports.length && reports.every(existsSync)
      ? reports.reduce(
          (total, file) => total + JSON.parse(readFileSync(file, "utf8")).numTotalTests,
          0,
        )
      : null
  console.log(
    `[tests] permanent inventory: ${files} files, ${definitions} static case definitions, Vitest cases: ${vitestCases ?? "unavailable"}, ${density} static cases per 10k production lines in src/`,
  )
  if (sourceReaders.length > 0) {
    console.warn("[tests] possible direct src/ text reads:", sourceReaders.join(", "))
  }
}
