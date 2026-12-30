export function hasDraft(): boolean {
  return Boolean(document.querySelector('[data-draft="true"]'));
}

export function mayLeaveDraft(): boolean {
  return !hasDraft() || window.confirm('Discard unsaved changes and leave this page?');
}
