/**
 * The palette a person chooses: `light` or `dark` forces one, `system` follows the device. kit.css
 * reads the choice from `data-theme` on any element, so a page sets it on its root.
 */
export type PuniTheme = 'light' | 'dark' | 'system';

/** Where a page keeps the choice: the root it sets `data-theme` on and the storage that keeps it. */
export interface PuniThemePage {
  readonly root: Pick<Element, 'setAttribute' | 'removeAttribute'>;
  readonly storage: Pick<Storage, 'setItem' | 'removeItem'>;
}

/** The storage key of the choice, which puniThemeScript reads back. */
const storageKey = 'puni-theme';

/** The page the app runs in: its document's root element and its local storage. */
function readCurrentPage(): PuniThemePage {
  return { root: document.documentElement, storage: localStorage };
}

/**
 * Stores `theme` and sets it as `data-theme` on the root, so that kit.css forces that palette;
 * `system` removes both, and the palette follows the device again. puniThemeScript restores the
 * stored choice on the next load before the page paints.
 */
export function setPuniTheme(theme: PuniTheme, page: PuniThemePage = readCurrentPage()): void {
  if (theme === 'system') {
    page.storage.removeItem(storageKey);
    page.root.removeAttribute('data-theme');
    return;
  }
  page.storage.setItem(storageKey, theme);
  page.root.setAttribute('data-theme', theme);
}

/**
 * The snippet an app inlines in a `<script>` of its `<head>`, before anything paints: it sets the
 * choice setPuniTheme stored as `data-theme` on the root, so that a forced palette shows from the
 * first frame. With no stored choice it leaves the root alone and the palette follows the device;
 * a stored value that is neither `light` nor `dark` throws, naming it, and the page follows the
 * device.
 */
export const puniThemeScript = `(() => {
  const theme = localStorage.getItem(${JSON.stringify(storageKey)});
  if (theme === null) return;
  if (theme !== 'light' && theme !== 'dark') {
    throw new Error('the stored theme ' + JSON.stringify(theme) + ' is neither light nor dark');
  }
  document.documentElement.setAttribute('data-theme', theme);
})();`;
