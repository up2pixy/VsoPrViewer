export type ResolvedTheme = 'light' | 'dark';
export type ThemePreference = 'auto' | 'light' | 'dark';

const STORAGE_KEY = 'vso-pr-viewer-theme';

/**
 * Detects GitHub's currently active color theme from `<html data-color-mode ...>`
 * and the system `prefers-color-scheme` media query when GitHub is set to `auto`.
 */
export function detectGitHubTheme(doc: Document = document): ResolvedTheme {
  const root = doc.documentElement;
  const colorMode = root.getAttribute('data-color-mode')?.toLowerCase();

  if (colorMode === 'dark') return 'dark';
  if (colorMode === 'light') return 'light';

  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;

  if (colorMode === 'auto') {
    const activeThemeName = prefersDark
      ? root.getAttribute('data-dark-theme')
      : root.getAttribute('data-light-theme');
    if (activeThemeName) {
      return activeThemeName.toLowerCase().includes('dark') ? 'dark' : 'light';
    }
  }

  return prefersDark ? 'dark' : 'light';
}

export function resolveTheme(
  preference: ThemePreference,
  githubTheme: ResolvedTheme
): ResolvedTheme {
  return preference === 'auto' ? githubTheme : preference;
}

export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'auto') {
      return stored;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'auto';
}

export function writeThemePreference(pref: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Subscribes to GitHub's color-mode attribute changes and OS color-scheme changes.
 */
export function observeGitHubTheme(onChange: (theme: ResolvedTheme) => void): () => void {
  const emit = () => onChange(detectGitHubTheme(document));

  const observer = new MutationObserver(emit);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-color-mode', 'data-dark-theme', 'data-light-theme'],
  });

  const mediaQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  mediaQuery?.addEventListener('change', emit);

  return () => {
    observer.disconnect();
    mediaQuery?.removeEventListener('change', emit);
  };
}
