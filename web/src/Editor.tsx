import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { EditorState, Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { basicSetup, EditorView } from 'codemirror';
import { useEffect, useRef } from 'react';
import type { Language } from './api.ts';

const MODES = { python, cpp, java, javascript };
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: 'var(--code-keyword)', fontWeight: '600' },
  { tag: [t.string, t.character, t.regexp], color: 'var(--code-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--code-number)' },
  { tag: t.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.definition(t.function(t.variableName))], color: 'var(--code-name)' },
]);

type Props = {
  label: string; language: Language; initial: string; readOnly?: boolean;
  onChange: (code: string) => void; onSubmit?: () => void;
};

/** Give it a new `key` to show other code: `initial` is read once. */
export default function Editor({ label, language, initial, readOnly = false, onChange, onSubmit }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const calls = useRef({ onChange, onSubmit });
  useEffect(() => { calls.current = { onChange, onSubmit }; });
  useEffect(() => {
    const view = new EditorView({
      parent: box.current!,
      doc: initial,
      extensions: [
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { calls.current.onSubmit?.(); return true; } }])),
        basicSetup, keymap.of([indentWithTab]), MODES[language](), indentUnit.of('    '), syntaxHighlighting(colours),
        EditorState.readOnly.of(readOnly),
        // Tab indents, so people who use a keyboard need to hear the way out
        EditorView.contentAttributes.of({ 'aria-label': `${label}. To leave, press Escape and then Tab.` }),
        EditorView.updateListener.of((u) => { if (u.docChanged) calls.current.onChange(u.state.doc.toString()); }),
      ],
    });
    return () => view.destroy();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="editor" ref={box} />;
}
