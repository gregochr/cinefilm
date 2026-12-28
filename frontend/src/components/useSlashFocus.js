import { useEffect } from 'react';

export function isTypingTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target.isContentEditable)
  );
}

/**
 * Pressing "/" focuses the page's search field (marked data-global-search) when not typing. Where the header's field is
 * not shown (a phone, a book fold), it presses the header's search button instead.
 */
export function useSlashFocus() {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      // A modal dialog (the search sheet is one) or an open menu owns the keyboard: nothing behind it may take focus,
      // and the sheet must not open under a menu.
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      const field = document.querySelector('[data-global-search]');
      // A browser ignores focus() on a hidden element, so the focus says whether the field took it.
      field?.focus();
      const took = field && document.activeElement === field;
      const opener = took ? null : document.querySelector('[data-search-opener="header"]');
      // Also keeps the slash out of the field.
      if (took || opener) event.preventDefault();
      opener?.click();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
