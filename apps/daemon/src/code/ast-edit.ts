import ts from "typescript";

export type SymbolEditAction = "replace" | "insert_before" | "insert_after";

export interface AstSymbolEditResult {
  updatedContent: string;
  symbolName: string;
  kind: string;
  startLine: number;
  endLine: number;
}

/**
 * Locates a TypeScript/JavaScript symbol by name (top-level `function`, `class`, `interface`,
 * `type`, `enum`, `const`, or `ClassName.methodName`) via the real TS Compiler AST and applies
 * a surgical `replace`, `insert_before`, or `insert_after` edit without fragile whitespace matching.
 */
export function editTypeScriptSymbol(params: {
  filePath: string;
  content: string;
  symbolName: string;
  action: SymbolEditAction;
  newCode: string;
}): AstSymbolEditResult {
  const { filePath, content, symbolName, action, newCode } = params;
  const scriptKind = filePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : filePath.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : /\.(?:js|mjs|cjs)$/i.test(filePath)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const targetClean = symbolName.trim();
  const dotIdx = targetClean.indexOf(".");
  const wantedClass = dotIdx > 0 ? targetClean.slice(0, dotIdx) : null;
  const wantedMember = dotIdx > 0 ? targetClean.slice(dotIdx + 1) : targetClean;

  let matchedNode: ts.Node | null = null;
  let matchedKind = "symbol";

  for (const stmt of sf.statements) {
    if (wantedClass) {
      if (ts.isClassDeclaration(stmt) && stmt.name?.text === wantedClass) {
        for (const member of stmt.members) {
          const mName =
            (ts.isMethodDeclaration(member) ||
              ts.isPropertyDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) &&
            member.name
              ? member.name.getText(sf).replace(/^["']|["']$/g, "")
              : null;
          if (mName === wantedMember) {
            matchedNode = member;
            matchedKind = "method";
            break;
          }
        }
      }
      if (matchedNode) break;
      continue;
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === wantedMember) {
      matchedNode = stmt;
      matchedKind = "function";
      break;
    }
    if (ts.isClassDeclaration(stmt) && stmt.name?.text === wantedMember) {
      matchedNode = stmt;
      matchedKind = "class";
      break;
    }
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === wantedMember) {
      matchedNode = stmt;
      matchedKind = "interface";
      break;
    }
    if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === wantedMember) {
      matchedNode = stmt;
      matchedKind = "type";
      break;
    }
    if (ts.isEnumDeclaration(stmt) && stmt.name.text === wantedMember) {
      matchedNode = stmt;
      matchedKind = "enum";
      break;
    }
    if (ts.isVariableStatement(stmt)) {
      const hit = stmt.declarationList.declarations.find(
        (d) => ts.isIdentifier(d.name) && d.name.text === wantedMember
      );
      if (hit) {
        matchedNode = stmt;
        matchedKind = "const";
        break;
      }
    }
  }

  if (!matchedNode) {
    throw new Error(
      `Symbol "${symbolName}" was not found in ${filePath}. Use code_symbols to check exact names (e.g. "MyClass.myMethod" or "myFunction").`
    );
  }

  // Include leading JSDoc comments when replacing, or start right before leading trivia on insert_before
  const nodeStart = matchedNode.getStart(sf, true);
  const fullStart = matchedNode.getFullStart();
  const leadingRanges = ts.getLeadingCommentRanges(content, fullStart);
  const effectiveStart =
    action === "replace" && leadingRanges && leadingRanges.length > 0
      ? leadingRanges[leadingRanges.length - 1]!.pos
      : nodeStart;
  const effectiveEnd = matchedNode.getEnd();

  const startLine = sf.getLineAndCharacterOfPosition(effectiveStart).line + 1;
  const endLine = sf.getLineAndCharacterOfPosition(effectiveEnd).line + 1;

  // Detect indentation at the node's line for clean inserts
  const lineStartIdx = content.lastIndexOf("\n", effectiveStart - 1) + 1;
  const indentMatch = content.slice(lineStartIdx, effectiveStart).match(/^[ \t]*/);
  const indent = indentMatch?.[0] ?? "";

  let updatedContent: string;
  if (action === "replace") {
    updatedContent = `${content.slice(0, effectiveStart)}${newCode}${content.slice(effectiveEnd)}`;
  } else if (action === "insert_before") {
    updatedContent = `${content.slice(0, effectiveStart)}${newCode}\n\n${indent}${content.slice(effectiveStart)}`;
  } else {
    updatedContent = `${content.slice(0, effectiveEnd)}\n\n${indent}${newCode}${content.slice(effectiveEnd)}`;
  }

  return {
    updatedContent,
    symbolName: targetClean,
    kind: matchedKind,
    startLine,
    endLine,
  };
}

