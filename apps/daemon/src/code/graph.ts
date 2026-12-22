import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type {
  CodeEdgeKind,
  CodeGraphCommunity,
  CodeGraphEdge,
  CodeGraphOverview,
  CodeGraphSnapshot,
  CodeImpactResult,
  CodeSymbolKind,
  CodeSymbolNode,
} from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "vendor",
  ".idea",
  ".vscode",
]);

const MAX_FILES_PER_REPO = 1200;
const MAX_FILE_BYTES = 256 * 1024;

interface ParsedSymbol {
  name: string;
  kind: CodeSymbolKind;
  line: number;
  endLine: number;
  exported: boolean;
  signature?: string;
  parentClass?: string;
}

interface ParsedRelation {
  sourceSymbol?: string; // undefined => file node
  targetRaw: string;
  kind: CodeEdgeKind;
  explanation: string;
  line?: number;
}

interface ParsedFileData {
  language: string;
  totalLines: number;
  symbols: ParsedSymbol[];
  relations: ParsedRelation[];
}

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".sql": "sql",
  ".prisma": "prisma",
  ".md": "markdown",
  ".mdx": "markdown",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
};

function detectLanguage(relPath: string): string | null {
  const base = path.basename(relPath);
  if (base === "Dockerfile" || base.startsWith("Dockerfile.")) return "docker";
  const ext = path.extname(relPath).toLowerCase();
  return EXT_TO_LANG[ext] ?? null;
}

function computeCommunity(relPath: string): string {
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length <= 1) return "(raíz)";
  if (
    (parts[0] === "apps" || parts[0] === "packages" || parts[0] === "services") &&
    parts.length >= 4 &&
    parts[2] === "src"
  ) {
    return `${parts[0]}/${parts[1]}/${parts[3]}`;
  }
  if ((parts[0] === "apps" || parts[0] === "packages") && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (parts[0] === "src" && parts.length >= 3) {
    return `src/${parts[1]}`;
  }
  return parts[0]!;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function parseTypeScriptOrJs(relPath: string, content: string, language: string): ParsedFileData {
  const scriptKind = relPath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : relPath.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : language === "javascript"
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const totalLines = sf.getLineAndCharacterOfPosition(content.length).line + 1;
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];

  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  const collectCalls = (bodyNode: ts.Node, callerName?: string) => {
    const seen = new Set<string>();
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        let callee = "";
        if (ts.isIdentifier(n.expression)) {
          callee = n.expression.text;
        } else if (ts.isPropertyAccessExpression(n.expression)) {
          callee = n.expression.name.text;
        }
        if (
          callee &&
          callee.length >= 3 &&
          !seen.has(callee) &&
          ![
            "log",
            "warn",
            "error",
            "map",
            "filter",
            "forEach",
            "reduce",
            "find",
            "some",
            "every",
            "push",
            "slice",
            "join",
            "split",
            "trim",
            "includes",
            "startsWith",
            "endsWith",
            "replace",
            "match",
            "test",
            "parse",
            "stringify",
            "keys",
            "values",
            "entries",
            "set",
            "get",
            "has",
            "delete",
            "then",
            "catch",
            "finally",
            "resolve",
            "reject",
            "expect",
            "describe",
            "it",
          ].includes(callee)
        ) {
          seen.add(callee);
          relations.push({
            sourceSymbol: callerName,
            targetRaw: callee,
            kind: "calls",
            explanation: `${callerName ?? path.basename(relPath)} llama a ${callee}()`,
            line: lineOf(n.getStart(sf)),
          });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(bodyNode);
  };

  for (const stmt of sf.statements) {
    const startLine = lineOf(stmt.getStart(sf));
    const endLine = lineOf(stmt.getEnd());

    // Imports & re-exports
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      const importedNames: string[] = [];
      const clause = stmt.importClause;
      if (clause?.name) importedNames.push(clause.name.text);
      if (clause?.namedBindings) {
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            importedNames.push(el.name.text);
          }
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          importedNames.push(`* as ${clause.namedBindings.name.text}`);
        }
      }
      const label =
        importedNames.length > 0
          ? importedNames.slice(0, 4).join(", ") + (importedNames.length > 4 ? ", …" : "")
          : "módulo";
      relations.push({
        targetRaw: spec,
        kind: "imports",
        explanation: `${path.basename(relPath)} importa ${label} desde "${spec}"`,
        line: startLine,
      });
      continue;
    }

    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      relations.push({
        targetRaw: spec,
        kind: "imports",
        explanation: `${path.basename(relPath)} re-exporta símbolos desde "${spec}"`,
        line: startLine,
      });
      continue;
    }

    // Classes + methods + heritage (extends / implements)
    if (ts.isClassDeclaration(stmt) && stmt.name) {
      const className = stmt.name.text;
      symbols.push({
        name: className,
        kind: "class",
        line: startLine,
        endLine,
        exported: hasExportModifier(stmt),
        signature: `class ${className}`,
      });

      if (stmt.heritageClauses) {
        for (const hc of stmt.heritageClauses) {
          const kind: CodeEdgeKind =
            hc.token === ts.SyntaxKind.ExtendsKeyword ? "extends" : "implements";
          for (const t of hc.types) {
            const targetName = t.expression.getText(sf).trim();
            if (targetName) {
              relations.push({
                sourceSymbol: className,
                targetRaw: targetName,
                kind,
                explanation:
                  kind === "extends"
                    ? `class ${className} extiende a ${targetName}`
                    : `class ${className} implementa ${targetName}`,
                line: lineOf(t.getStart(sf)),
              });
            }
          }
        }
      }

      for (const member of stmt.members) {
        if (ts.isMethodDeclaration(member) && member.name) {
          const mName = member.name.getText(sf).replace(/^["']|["']$/g, "");
          if (mName) {
            const fullMethod = `${className}.${mName}`;
            symbols.push({
              name: fullMethod,
              kind: "method",
              line: lineOf(member.getStart(sf)),
              endLine: lineOf(member.getEnd()),
              exported: hasExportModifier(stmt),
              parentClass: className,
              signature: `${className}.${mName}(...)`,
            });
            if (member.body) collectCalls(member.body, fullMethod);
          }
        }
      }
      continue;
    }

    // Interfaces
    if (ts.isInterfaceDeclaration(stmt)) {
      const iName = stmt.name.text;
      symbols.push({
        name: iName,
        kind: "interface",
        line: startLine,
        endLine,
        exported: hasExportModifier(stmt),
        signature: `interface ${iName}`,
      });
      if (stmt.heritageClauses) {
        for (const hc of stmt.heritageClauses) {
          for (const t of hc.types) {
            const targetName = t.expression.getText(sf).trim();
            if (targetName) {
              relations.push({
                sourceSymbol: iName,
                targetRaw: targetName,
                kind: "extends",
                explanation: `interface ${iName} extiende a ${targetName}`,
                line: lineOf(t.getStart(sf)),
              });
            }
          }
        }
      }
      continue;
    }

    // Type aliases & Enums
    if (ts.isTypeAliasDeclaration(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "type",
        line: startLine,
        endLine,
        exported: hasExportModifier(stmt),
        signature: `type ${stmt.name.text}`,
      });
      continue;
    }

    if (ts.isEnumDeclaration(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "enum",
        line: startLine,
        endLine,
        exported: hasExportModifier(stmt),
        signature: `enum ${stmt.name.text}`,
      });
      continue;
    }

    // Functions
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const fName = stmt.name.text;
      const params = stmt.parameters.map((p) => p.name.getText(sf)).join(", ");
      symbols.push({
        name: fName,
        kind: "function",
        line: startLine,
        endLine,
        exported: hasExportModifier(stmt),
        signature: `function ${fName}(${params})`,
      });
      if (stmt.body) collectCalls(stmt.body, fName);
      continue;
    }

    // Exported const / arrow functions / Zod schemas
    if (ts.isVariableStatement(stmt)) {
      const exported = hasExportModifier(stmt);
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const vName = decl.name.text;
        const init = decl.initializer;
        const isFn =
          init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        if (exported || isFn) {
          symbols.push({
            name: vName,
            kind: isFn ? "function" : vName.endsWith("Schema") ? "schema" : "const",
            line: startLine,
            endLine,
            exported,
            signature: isFn ? `const ${vName} = (...) =>` : `const ${vName}`,
          });
          if (isFn && init.body) {
            collectCalls(init.body, vName);
          }
        }
      }
    }
  }

  return { language, totalLines, symbols, relations };
}

function parsePython(relPath: string, content: string): ParsedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;

    const fromImp = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)$/);
    if (fromImp?.[1]) {
      relations.push({
        targetRaw: fromImp[1],
        kind: "imports",
        explanation: `${path.basename(relPath)} importa ${fromImp[2]?.trim().slice(0, 40)} desde ${fromImp[1]}`,
        line: lineNum,
      });
      continue;
    }

    const imp = line.match(/^\s*import\s+([A-Za-z0-9_.]+)/);
    if (imp?.[1]) {
      relations.push({
        targetRaw: imp[1],
        kind: "imports",
        explanation: `${path.basename(relPath)} importa el módulo ${imp[1]}`,
        line: lineNum,
      });
      continue;
    }

    const cls = line.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\(([^)]*)\))?:/);
    if (cls?.[1]) {
      symbols.push({
        name: cls[1],
        kind: "class",
        line: lineNum,
        endLine: lineNum,
        exported: !cls[1].startsWith("_"),
        signature: `class ${cls[1]}`,
      });
      if (cls[2]) {
        for (const base of cls[2].split(",").map((s) => s.trim()).filter(Boolean)) {
          relations.push({
            sourceSymbol: cls[1],
            targetRaw: base,
            kind: "extends",
            explanation: `class ${cls[1]} hereda de ${base}`,
            line: lineNum,
          });
        }
      }
      continue;
    }

    const fn = line.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
    if (fn?.[1]) {
      symbols.push({
        name: fn[1],
        kind: "function",
        line: lineNum,
        endLine: lineNum,
        exported: !fn[1].startsWith("_"),
        signature: `def ${fn[1]}(${fn[2]?.trim() ?? ""})`,
      });
    }
  }

  return { language: "python", totalLines: lines.length, symbols, relations };
}

function parseGo(relPath: string, content: string): ParsedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;

    const imp = line.match(/^\s*(?:import\s+)?"([^"]+)"/);
    if (imp?.[1]) {
      relations.push({
        targetRaw: imp[1],
        kind: "imports",
        explanation: `${path.basename(relPath)} importa "${imp[1]}"`,
        line: lineNum,
      });
    }

    const typ = line.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/);
    if (typ?.[1]) {
      symbols.push({
        name: typ[1],
        kind: typ[2] === "interface" ? "interface" : "class",
        line: lineNum,
        endLine: lineNum,
        exported: /^[A-Z]/.test(typ[1]),
        signature: `type ${typ[1]} ${typ[2]}`,
      });
    }

    const fn = line.match(/^func\s+(?:\([^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (fn?.[1]) {
      symbols.push({
        name: fn[1],
        kind: "function",
        line: lineNum,
        endLine: lineNum,
        exported: /^[A-Z]/.test(fn[1]),
        signature: `func ${fn[1]}(...)`,
      });
    }
  }

  return { language: "go", totalLines: lines.length, symbols, relations };
}

function parseRust(relPath: string, content: string): ParsedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;

    const useM = line.match(/^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:]+)/);
    if (useM?.[1]) {
      relations.push({
        targetRaw: useM[1],
        kind: "imports",
        explanation: `${path.basename(relPath)} usa ${useM[1]}`,
        line: lineNum,
      });
    }

    const item = line.match(/^\s*(pub\s+)?(?:async\s+)?(fn|struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (item?.[2] && item[3]) {
      const kind: CodeSymbolKind =
        item[2] === "fn"
          ? "function"
          : item[2] === "enum"
            ? "enum"
            : item[2] === "trait"
              ? "interface"
              : "class";
      symbols.push({
        name: item[3],
        kind,
        line: lineNum,
        endLine: lineNum,
        exported: Boolean(item[1]),
        signature: `${item[2]} ${item[3]}`,
      });
    }

    const implFor = line.match(/^\s*impl\s+([A-Za-z_][A-Za-z0-9_]*)\s+for\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (implFor?.[1] && implFor[2]) {
      relations.push({
        sourceSymbol: implFor[2],
        targetRaw: implFor[1],
        kind: "implements",
        explanation: `${implFor[2]} implementa trait ${implFor[1]}`,
        line: lineNum,
      });
    }
  }

  return { language: "rust", totalLines: lines.length, symbols, relations };
}

function parseSqlOrPrisma(relPath: string, content: string, language: string): ParsedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];
  let currentTable: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;

    if (language === "sql") {
      const tbl = line.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"'\[]?([A-Za-z_][A-Za-z0-9_.]*)[`"'\]]?/i);
      if (tbl?.[1]) {
        currentTable = tbl[1];
        symbols.push({
          name: tbl[1],
          kind: "table",
          line: lineNum,
          endLine: lineNum,
          exported: true,
          signature: `TABLE ${tbl[1]}`,
        });
      }
      const ref = line.match(/REFERENCES\s+[`"'\[]?([A-Za-z_][A-Za-z0-9_.]*)[`"'\]]?/i);
      if (ref?.[1]) {
        relations.push({
          sourceSymbol: currentTable,
          targetRaw: ref[1],
          kind: "references_table",
          explanation: `Tabla ${currentTable ?? path.basename(relPath)} referencia a la tabla ${ref[1]}`,
          line: lineNum,
        });
      }
    } else {
      const model = line.match(/^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
      if (model?.[1]) {
        currentTable = model[1];
        symbols.push({
          name: model[1],
          kind: "table",
          line: lineNum,
          endLine: lineNum,
          exported: true,
          signature: `model ${model[1]}`,
        });
      } else if (currentTable && line.includes("@relation")) {
        const fieldType = line.match(/^\s*[A-Za-z_][A-Za-z0-9_]*\s+([A-Z][A-Za-z0-9_]*)/);
        if (fieldType?.[1] && fieldType[1] !== currentTable) {
          relations.push({
            sourceSymbol: currentTable,
            targetRaw: fieldType[1],
            kind: "references_table",
            explanation: `Modelo Prisma ${currentTable} se relaciona con ${fieldType[1]}`,
            line: lineNum,
          });
        }
      }
    }
  }

  return { language, totalLines: lines.length, symbols, relations };
}

function parseMarkdownOrConfig(relPath: string, content: string, language: string): ParsedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: ParsedSymbol[] = [];
  const relations: ParsedRelation[] = [];

  if (language === "markdown") {
    const seenTargets = new Set<string>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const lineNum = i + 1;
      const h = line.match(/^#\s+(.+)$/);
      if (h?.[1] && symbols.length === 0) {
        symbols.push({
          name: h[1].trim().slice(0, 80),
          kind: "doc",
          line: lineNum,
          endLine: lineNum,
          exported: true,
        });
      }
      for (const m of line.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|py|go|rs|sql|json|yaml|yml|md))`/g)) {
        const ref = m[1];
        if (ref && !seenTargets.has(ref)) {
          seenTargets.add(ref);
          relations.push({
            targetRaw: ref,
            kind: "documents",
            explanation: `${path.basename(relPath)} documenta o referencia a ${ref}`,
            line: lineNum,
          });
        }
      }
    }
  } else {
    symbols.push({
      name: path.basename(relPath),
      kind: "config",
      line: 1,
      endLine: lines.length,
      exported: false,
    });
  }

  return { language, totalLines: lines.length, symbols, relations };
}

function parseFileContent(relPath: string, content: string, language: string): ParsedFileData {
  if (language === "typescript" || language === "javascript") {
    return parseTypeScriptOrJs(relPath, content, language);
  }
  if (language === "python") return parsePython(relPath, content);
  if (language === "go") return parseGo(relPath, content);
  if (language === "rust") return parseRust(relPath, content);
  if (language === "sql" || language === "prisma") {
    return parseSqlOrPrisma(relPath, content, language);
  }
  return parseMarkdownOrConfig(relPath, content, language);
}

function walkRepoFiles(rootPath: string): Array<{ relPath: string; fullPath: string; mtimeMs: number; size: number; language: string }> {
  const results: Array<{
    relPath: string;
    fullPath: string;
    mtimeMs: number;
    size: number;
    language: string;
  }> = [];

  const walk = (dir: string) => {
    if (results.length >= MAX_FILES_PER_REPO) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MAX_FILES_PER_REPO) break;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(rootPath, fullPath).replace(/\\/g, "/");
        const language = detectLanguage(relPath);
        if (!language) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            results.push({
              relPath,
              fullPath,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              language,
            });
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  walk(rootPath);
  return results;
}

/**
 * Deterministic local Code Graph engine (inspired by Graphify, zero Python/C++ deps).
 * Uses the TypeScript Compiler API for real TS/JS AST parsing and structural extractors for
 * Python, Go, Rust, SQL, Prisma, Markdown, and configs, cached incrementally in SQLite.
 */
export class CodeGraphService {
  constructor(private readonly database: GladosDatabase) {}

  buildGraph(
    rootPath: string,
    options?: { forceRefresh?: boolean; view?: "files" | "symbols" }
  ): CodeGraphSnapshot {
    const resolvedRoot = path.resolve(rootPath);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      throw new Error(`Carpeta de proyecto no encontrada: ${resolvedRoot}`);
    }

    if (options?.forceRefresh) {
      this.database.clearCachedCodeGraph(resolvedRoot);
    }

    const cached = this.database.listCachedCodeFiles(resolvedRoot);
    const liveFiles = walkRepoFiles(resolvedRoot);
    const liveSet = new Set(liveFiles.map((f) => f.relPath));

    // Prune deleted files from cache
    for (const oldPath of cached.keys()) {
      if (!liveSet.has(oldPath)) {
        this.database.deleteCachedCodeFile(resolvedRoot, oldPath);
      }
    }

    const parsedByFile = new Map<string, ParsedFileData>();
    for (const file of liveFiles) {
      const hit = cached.get(file.relPath);
      if (hit && Math.abs(hit.mtimeMs - file.mtimeMs) < 2 && hit.size === file.size) {
        try {
          parsedByFile.set(file.relPath, JSON.parse(hit.parsedJson) as ParsedFileData);
          continue;
        } catch {
          // fall through to re-parse
        }
      }
      try {
        const raw = fs.readFileSync(file.fullPath, "utf8");
        const parsed = parseFileContent(file.relPath, raw, file.language);
        parsedByFile.set(file.relPath, parsed);
        this.database.upsertCachedCodeFile({
          rootPath: resolvedRoot,
          filePath: file.relPath,
          mtimeMs: file.mtimeMs,
          size: file.size,
          language: file.language,
          parsedJson: JSON.stringify(parsed),
        });
      } catch {
        // skip unreadable file
      }
    }

    // Build full node table (files + symbols)
    const fileNodes = new Map<string, CodeSymbolNode>();
    const symbolNodes = new Map<string, CodeSymbolNode>();
    const symbolIdsByName = new Map<string, string[]>();
    const filePathByStem = new Map<string, string>();
    const languages: Record<string, number> = {};

    for (const [relPath, parsed] of parsedByFile.entries()) {
      languages[parsed.language] = (languages[parsed.language] ?? 0) + 1;
      const community = computeCommunity(relPath);
      const fileId = `file:${relPath}`;
      fileNodes.set(relPath, {
        id: fileId,
        name: path.basename(relPath),
        kind: "file",
        filePath: relPath,
        language: parsed.language,
        line: 1,
        endLine: Math.max(1, parsed.totalLines),
        exported: true,
        community,
        degree: 0,
        inDegree: 0,
        outDegree: 0,
      });

      const noExt = relPath.replace(/\.[^.]+$/, "");
      filePathByStem.set(relPath.toLowerCase(), relPath);
      filePathByStem.set(noExt.toLowerCase(), relPath);
      if (noExt.endsWith("/index")) {
        filePathByStem.set(noExt.slice(0, -"/index".length).toLowerCase(), relPath);
      }

      for (const sym of parsed.symbols) {
        const symId = `sym:${relPath}#${sym.name}@${sym.line}`;
        const node: CodeSymbolNode = {
          id: symId,
          name: sym.name,
          kind: sym.kind,
          filePath: relPath,
          language: parsed.language,
          line: sym.line,
          endLine: Math.max(sym.line, sym.endLine),
          exported: sym.exported,
          community,
          degree: 0,
          inDegree: 0,
          outDegree: 0,
          signature: sym.signature,
        };
        symbolNodes.set(symId, node);
        const key = sym.name.toLowerCase();
        const list = symbolIdsByName.get(key) ?? [];
        list.push(symId);
        symbolIdsByName.set(key, list);
      }
    }

    const resolveRelativeImport = (fromFile: string, spec: string): string | null => {
      if (spec.startsWith(".")) {
        const baseDir = path.posix.dirname(fromFile);
        const joined = path.posix
          .normalize(baseDir === "." ? spec : `${baseDir}/${spec}`)
          .replace(/\.(?:js|jsx|mjs|cjs)$/i, "");
        const candidates = [
          joined,
          `${joined}.ts`,
          `${joined}.tsx`,
          `${joined}.js`,
          `${joined}.jsx`,
          `${joined}.py`,
          `${joined}/index`,
        ];
        for (const c of candidates) {
          const hit = filePathByStem.get(c.toLowerCase());
          if (hit) return hit;
        }
        return null;
      }

      // Workspace package or suffix path match (e.g. `@glados/shared` or `src/utils/foo.ts`)
      const direct = filePathByStem.get(spec.toLowerCase().replace(/^\/+/, ""));
      if (direct) return direct;

      // Python dotted module -> path match
      if (spec.includes(".") && !spec.includes("/")) {
        const asPath = spec.replace(/\./g, "/").toLowerCase();
        const hit = filePathByStem.get(asPath);
        if (hit) return hit;
      }

      // Suffix match for docs referencing e.g. `engine/react-loop.ts`
      const lowerSpec = spec.toLowerCase().replace(/^\/+/, "");
      for (const rel of parsedByFile.keys()) {
        if (rel.toLowerCase() === lowerSpec || rel.toLowerCase().endsWith(`/${lowerSpec}`)) {
          return rel;
        }
      }
      return null;
    };

    const view = options?.view ?? "symbols";
    const edges: CodeGraphEdge[] = [];
    const seenEdges = new Set<string>();

    const addEdge = (edge: CodeGraphEdge) => {
      if (edge.source === edge.target) return;
      const key = `${edge.source}|${edge.target}|${edge.kind}`;
      if (seenEdges.has(key)) return;
      seenEdges.add(key);
      edges.push(edge);
    };

    // Build edges
    for (const [relPath, parsed] of parsedByFile.entries()) {
      const fileId = `file:${relPath}`;

      if (view === "symbols") {
        for (const sym of parsed.symbols) {
          if (sym.kind === "method") continue; // keep graph clean, methods linked via calls
          const symId = `sym:${relPath}#${sym.name}@${sym.line}`;
          addEdge({
            source: fileId,
            target: symId,
            kind: "defines",
            explanation: `${path.basename(relPath)} define ${sym.kind} ${sym.name}`,
            line: sym.line,
          });
        }
      }

      for (const rel of parsed.relations) {
        if (rel.kind === "imports" || rel.kind === "documents") {
          const targetFile = resolveRelativeImport(relPath, rel.targetRaw);
          if (targetFile) {
            addEdge({
              source: fileId,
              target: `file:${targetFile}`,
              kind: rel.kind,
              explanation: rel.explanation,
              line: rel.line,
            });
          }
          continue;
        }

        // Symbol-to-symbol relationships: calls, extends, implements, references_table
        const targetIds = symbolIdsByName.get(rel.targetRaw.toLowerCase());
        if (!targetIds || targetIds.length === 0) continue;
        // Prefer exported symbol from another file, otherwise first match
        const targetSymId =
          targetIds.find((id) => {
            const n = symbolNodes.get(id);
            return n && n.filePath !== relPath && n.exported;
          }) ?? targetIds[0]!;
        const targetNode = symbolNodes.get(targetSymId);
        if (!targetNode) continue;

        if (view === "files") {
          addEdge({
            source: fileId,
            target: `file:${targetNode.filePath}`,
            kind: rel.kind,
            explanation: rel.explanation,
            line: rel.line,
          });
        } else {
          let sourceId = fileId;
          if (rel.sourceSymbol) {
            const localMatch = [...symbolNodes.values()].find(
              (n) => n.filePath === relPath && n.name === rel.sourceSymbol
            );
            if (localMatch) sourceId = localMatch.id;
          }
          addEdge({
            source: sourceId,
            target: targetSymId,
            kind: rel.kind,
            explanation: rel.explanation,
            line: rel.line,
          });
        }
      }
    }

    const activeNodesMap = new Map<string, CodeSymbolNode>();
    for (const n of fileNodes.values()) activeNodesMap.set(n.id, n);
    if (view === "symbols") {
      for (const n of symbolNodes.values()) activeNodesMap.set(n.id, n);
    }

    // Compute in/out/total degrees
    for (const e of edges) {
      const s = activeNodesMap.get(e.source);
      const t = activeNodesMap.get(e.target);
      if (s) {
        s.outDegree += 1;
        s.degree += 1;
      }
      if (t) {
        t.inDegree += 1;
        t.degree += 1;
      }
    }

    // Communities summary
    const commMap = new Map<string, CodeGraphCommunity>();
    for (const f of fileNodes.values()) {
      const entry = commMap.get(f.community) ?? {
        id: f.community,
        label: f.community,
        fileCount: 0,
        symbolCount: 0,
      };
      entry.fileCount += 1;
      commMap.set(f.community, entry);
    }
    for (const s of symbolNodes.values()) {
      const entry = commMap.get(s.community);
      if (entry) entry.symbolCount += 1;
    }

    const communities = [...commMap.values()].sort(
      (a, b) => b.fileCount - a.fileCount || a.label.localeCompare(b.label)
    );

    const nodes = [...activeNodesMap.values()];
    const hubs = [...fileNodes.values()]
      .sort((a, b) => b.inDegree - a.inDegree || b.degree - a.degree)
      .slice(0, 12);

    const overview: CodeGraphOverview = {
      rootPath: resolvedRoot,
      indexedAt: new Date().toISOString(),
      fileCount: fileNodes.size,
      symbolCount: symbolNodes.size,
      edgeCount: edges.length,
      languages,
      communities,
      hubs,
    };

    return { overview, nodes, edges };
  }

  findSymbols(
    rootPath: string,
    query: string,
    kind?: CodeSymbolKind,
    limit = 40
  ): CodeSymbolNode[] {
    const graph = this.buildGraph(rootPath, { view: "symbols" });
    const q = query.trim().toLowerCase();
    return graph.nodes
      .filter((n) => {
        if (kind && n.kind !== kind) return false;
        if (!q) return n.kind !== "file";
        return (
          n.name.toLowerCase().includes(q) ||
          n.filePath.toLowerCase().includes(q) ||
          (n.signature?.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => {
        const aExact = a.name.toLowerCase() === q ? 1 : 0;
        const bExact = b.name.toLowerCase() === q ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        return b.degree - a.degree;
      })
      .slice(0, limit);
  }

  getImpact(rootPath: string, targetQuery: string, maxHops = 2): CodeImpactResult | null {
    const graph = this.buildGraph(rootPath, { view: "symbols" });
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const target = this.resolveTargetNode(graph.nodes, targetQuery);
    if (!target) return null;

    const incomingAdj = new Map<string, CodeGraphEdge[]>();
    const outgoingAdj = new Map<string, CodeGraphEdge[]>();
    for (const e of graph.edges) {
      if (e.kind === "defines") continue;
      const outList = outgoingAdj.get(e.source) ?? [];
      outList.push(e);
      outgoingAdj.set(e.source, outList);

      const inList = incomingAdj.get(e.target) ?? [];
      inList.push(e);
      incomingAdj.set(e.target, inList);
    }

    const bfs = (
      startId: string,
      adj: Map<string, CodeGraphEdge[]>,
      pickNext: (e: CodeGraphEdge) => string
    ) => {
      const visited = new Set<string>([startId]);
      const queue: Array<{ id: string; hops: number }> = [{ id: startId, hops: 0 }];
      const results: Array<{ node: CodeSymbolNode; edge: CodeGraphEdge; hops: number }> = [];

      while (queue.length > 0 && results.length < 60) {
        const curr = queue.shift()!;
        if (curr.hops >= maxHops) continue;
        for (const edge of adj.get(curr.id) ?? []) {
          const nextId = pickNext(edge);
          if (visited.has(nextId)) continue;
          const nextNode = nodeById.get(nextId);
          if (!nextNode) continue;
          visited.add(nextId);
          results.push({ node: nextNode, edge, hops: curr.hops + 1 });
          queue.push({ id: nextId, hops: curr.hops + 1 });
        }
      }
      return results;
    };

    const incoming = bfs(target.id, incomingAdj, (e) => e.source);
    const outgoing = bfs(target.id, outgoingAdj, (e) => e.target);
    const affectedFiles = [
      ...new Set([target.filePath, ...incoming.map((x) => x.node.filePath)]),
    ];

    return { target, incoming, outgoing, affectedFiles };
  }

  findShortestPath(
    rootPath: string,
    fromQuery: string,
    toQuery: string
  ): { nodes: CodeSymbolNode[]; edges: CodeGraphEdge[] } | null {
    const graph = this.buildGraph(rootPath, { view: "symbols" });
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const start = this.resolveTargetNode(graph.nodes, fromQuery);
    const goal = this.resolveTargetNode(graph.nodes, toQuery);
    if (!start || !goal) return null;
    if (start.id === goal.id) return { nodes: [start], edges: [] };

    const adj = new Map<string, Array<{ nextId: string; edge: CodeGraphEdge }>>();
    for (const e of graph.edges) {
      const fwd = adj.get(e.source) ?? [];
      fwd.push({ nextId: e.target, edge: e });
      adj.set(e.source, fwd);

      const rev = adj.get(e.target) ?? [];
      rev.push({ nextId: e.source, edge: e });
      adj.set(e.target, rev);
    }

    const parent = new Map<string, { prevId: string; edge: CodeGraphEdge }>();
    const visited = new Set<string>([start.id]);
    const queue: string[] = [start.id];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const step of adj.get(curr) ?? []) {
        if (visited.has(step.nextId)) continue;
        visited.add(step.nextId);
        parent.set(step.nextId, { prevId: curr, edge: step.edge });
        if (step.nextId === goal.id) {
          const pathNodes: CodeSymbolNode[] = [];
          const pathEdges: CodeGraphEdge[] = [];
          let trace: string | undefined = goal.id;
          while (trace) {
            const n = nodeById.get(trace);
            if (n) pathNodes.unshift(n);
            const p = parent.get(trace);
            if (p) {
              pathEdges.unshift(p.edge);
              trace = p.prevId;
            } else {
              trace = undefined;
            }
          }
          return { nodes: pathNodes, edges: pathEdges };
        }
        queue.push(step.nextId);
      }
    }
    return null;
  }

  private resolveTargetNode(nodes: CodeSymbolNode[], query: string): CodeSymbolNode | null {
    const q = query.trim().replace(/\\/g, "/").toLowerCase();
    if (!q) return null;
    return (
      nodes.find((n) => n.id.toLowerCase() === q) ??
      nodes.find((n) => n.kind === "file" && n.filePath.toLowerCase() === q) ??
      nodes.find((n) => n.kind !== "file" && n.name.toLowerCase() === q) ??
      nodes.find((n) => n.kind === "file" && n.filePath.toLowerCase().endsWith(`/${q}`)) ??
      nodes.find((n) => n.name.toLowerCase() === q) ??
      nodes.find((n) => n.filePath.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)) ??
      null
    );
  }
}

