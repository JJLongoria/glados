import { useEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { rust } from "@codemirror/lang-rust";
import { xml } from "@codemirror/lang-xml";

interface CodeFileEditorProps {
  filePath: string;
  value: string;
  readOnly?: boolean;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
}

function getLanguageExtension(filePath: string): Extension[] {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() ?? lower;

  if (/\.(tsx|jsx)$/.test(base)) {
    return [javascript({ typescript: base.endsWith(".tsx"), jsx: true })];
  }
  if (/\.(ts|mts|cts)$/.test(base)) {
    return [javascript({ typescript: true, jsx: false })];
  }
  if (/\.(js|mjs|cjs)$/.test(base)) {
    return [javascript({ typescript: false, jsx: false })];
  }
  if (/\.(json|jsonc|webmanifest)$/.test(base) || base === ".prettierrc" || base === ".eslintrc") {
    return [json()];
  }
  if (/\.(md|mdx|markdown|mdc)$/.test(base)) {
    return [markdown()];
  }
  if (/\.(css|scss|less)$/.test(base)) {
    return [css()];
  }
  if (/\.(html|htm|svelte|vue)$/.test(base)) {
    return [html()];
  }
  if (/\.py$/.test(base)) {
    return [python()];
  }
  if (/\.sql$/.test(base)) {
    return [sql()];
  }
  if (/\.(ya?ml)$/.test(base)) {
    return [yaml()];
  }
  if (/\.rs$/.test(base)) {
    return [rust()];
  }
  if (/\.(xml|svg|csproj|plist|xaml)$/.test(base)) {
    return [xml()];
  }
  return [];
}

const apertureThemeOverrides = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "12.5px",
    backgroundColor: "#0a0d13",
  },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-gutters": {
    backgroundColor: "#0d111a",
    color: "#52607a",
    borderRight: "1px solid #1e2636",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "#141b29",
    color: "#9db0d1",
  },
  ".cm-activeLine": {
    backgroundColor: "rgba(0, 200, 255, 0.05)",
  },
  ".cm-cursor": {
    borderLeftColor: "#ff8c1a",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "rgba(0, 200, 255, 0.22) !important",
  },
});

/**
 * Lightweight, zero-native-dependency CodeMirror 6 editor with Aperture theme,
 * syntax highlighting, line numbers, search (Ctrl+F), and Ctrl+S save hook.
 */
export function CodeFileEditor({
  filePath,
  value,
  readOnly = false,
  onChange,
  onSave,
}: CodeFileEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  // Recreate EditorView when switching filePath or readOnly mode
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
    ]);

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChangeRef.current(update.state.doc.toString());
      }
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        oneDark,
        apertureThemeOverrides,
        ...getLanguageExtension(filePath),
        EditorState.readOnly.of(readOnly),
        saveKeymap,
        updateListener,
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, readOnly]);

  // Sync external reloads (e.g. clicking Reload from disk) without recreating view
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />;
}

