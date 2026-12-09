import type { Extension } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { go } from '@codemirror/lang-go';
import { rust } from '@codemirror/lang-rust';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { sql } from '@codemirror/lang-sql';

/**
 * Resolves a CodeMirror 6 language extension from a repository file path.
 * Returns an empty extension array for unrecognized file types.
 */
export function getLanguageExtension(filePath: string): Extension {
  const fileName = filePath.split('/').pop()?.toLowerCase() ?? '';
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1) : '';

  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'json':
    case 'jsonc':
      return json();
    case 'css':
    case 'scss':
    case 'less':
      return css();
    case 'html':
    case 'htm':
      return html();
    case 'md':
    case 'mdx':
    case 'markdown':
      return markdown();
    case 'py':
    case 'pyi':
      return python();
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
    case 'hh':
      return cpp();
    case 'java':
    case 'cs':
    case 'kt':
    case 'kts':
      // C#/Kotlin share C-family syntax closely enough for clean read-only highlighting
      return java();
    case 'go':
      return go();
    case 'rs':
      return rust();
    case 'xml':
    case 'svg':
    case 'csproj':
    case 'vbproj':
    case 'fsproj':
    case 'props':
    case 'targets':
    case 'xaml':
    case 'plist':
      return xml();
    case 'yml':
    case 'yaml':
      return yaml();
    case 'sql':
      return sql();
    default:
      return [];
  }
}
