import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, reconstructDiffSides } from '../src/adapter/diffParser';

const SAMPLE_DIFF = `diff --git a/src/app.ts b/src/app.ts
index 1234567..89abcdef 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 export { a, b };
diff --git a/src/newFile.ts b/src/newFile.ts
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/src/newFile.ts
@@ -0,0 +1,2 @@
+export const hello = 'world';
+export const num = 42;
diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt
diff --git a/assets/logo.png b/assets/logo.png
new file mode 100644
Binary files /dev/null and b/assets/logo.png differ
`;

describe('parseUnifiedDiff', () => {
  it('parses modified, added, renamed, and binary files with accurate line numbers', () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(files).toHaveLength(4);

    const modified = files[0];
    expect(modified.path).toBe('src/app.ts');
    expect(modified.status).toBe('modified');
    expect(modified.additions).toBe(2);
    expect(modified.deletions).toBe(1);
    expect(modified.hunks).toHaveLength(1);
    expect(modified.hunks[0].lines).toEqual([
      { type: 'context', content: 'const a = 1;', oldLineNumber: 1, newLineNumber: 1 },
      { type: 'deletion', content: 'const b = 2;', oldLineNumber: 2, newLineNumber: null },
      { type: 'addition', content: 'const b = 3;', oldLineNumber: null, newLineNumber: 2 },
      { type: 'addition', content: 'const c = 4;', oldLineNumber: null, newLineNumber: 3 },
      { type: 'context', content: 'export { a, b };', oldLineNumber: 3, newLineNumber: 4 },
    ]);

    const added = files[1];
    expect(added.path).toBe('src/newFile.ts');
    expect(added.status).toBe('added');
    expect(added.additions).toBe(2);
    expect(added.deletions).toBe(0);

    const renamed = files[2];
    expect(renamed.status).toBe('renamed');
    expect(renamed.oldPath).toBe('old name.txt');
    expect(renamed.path).toBe('new name.txt');

    const binary = files[3];
    expect(binary.path).toBe('assets/logo.png');
    expect(binary.status).toBe('added');
    expect(binary.isBinary).toBe(true);
  });

  it('returns empty array for empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('reconstructs before/after sides cleanly from diff hunks', () => {
    const [modified] = parseUnifiedDiff(SAMPLE_DIFF);
    const sides = reconstructDiffSides(modified);
    expect(sides.original).toBe(['const a = 1;', 'const b = 2;', 'export { a, b };'].join('\n'));
    expect(sides.modified).toBe(
      ['const a = 1;', 'const b = 3;', 'const c = 4;', 'export { a, b };'].join('\n')
    );
  });
});
