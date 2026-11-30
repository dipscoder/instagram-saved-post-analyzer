/** Light, dark, or whatever the device uses. Kept in localStorage; the page applies it before first paint. */
export type Theme = 'light' | 'dark' | 'system';

const QUERY = '(prefers-color-scheme: dark)';

export function readTheme(): Theme {
  try {
    const t = localStorage.getItem('theme');
    return t === 'dark' || t === 'system' ? t : 'light';
  } catch {
    return 'light';
  }
}

function apply(theme: Theme): void {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia(QUERY).matches);
  document.documentElement.classList.toggle('dark', dark);
}

export function setTheme(theme: Theme): void {
  try {
    localStorage.setItem('theme', theme);
  } catch {
    // Private windows can refuse storage; the choice still holds for this visit.
  }
  apply(theme);
}

/** Follows the device while the choice is System: a phone switching to dark at sunset follows. */
export function followSystem(): () => void {
  const media = window.matchMedia(QUERY);
  const onChange = () => readTheme() === 'system' && apply('system');
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
