// iOS zooms the page on focusing a field under 16px, at any width: base.css holds every field to it on touch screens.
import { afterEach, expect, it } from 'vitest';
import { applyStylesheetAt } from '../test/mediaRules.js';

let removals = [];
afterEach(() => {
  removals.forEach((remove) => remove());
  removals = [];
  document.body.textContent = '';
});

/** The size a field ends up with on a touch screen, over its own stylesheet's size, inside `around`. */
function sizeOf(tag, className, file, around = '') {
  removals = [applyStylesheetAt('(any-pointer: coarse)', file)];
  if (file !== 'base.css') removals.push(applyStylesheetAt('(any-pointer: coarse)', 'base.css'));
  const field = document.createElement(tag);
  field.setAttribute('class', className);
  const box = document.createElement('div');
  box.setAttribute('class', around);
  box.appendChild(field);
  document.body.appendChild(box);
  return getComputedStyle(field).fontSize;
}

it.each([
  ['input', 'searchbox__input', 'base.css'],
  ['input', 'signin__input', 'base.css'],
  ['input', 'admin__number', 'browse.css'],
  ['input', 'ee__input', 'editeditions.css'],
  ['input', 'fixmatch__input', 'editeditions.css'],
  ['input', 'xmas-add__input', 'christmas.css'],
  ['select', 'picker', 'base.css'],
  ['textarea', '', 'base.css'],
])('gives a %s.%s 16px', (tag, className, file) => {
  expect(sizeOf(tag, className, file)).toBe('16px');
});

it.each([
  ['search-sheet__input', 'search.css', 'search-sheet__field', '17px'],
  ['xmas-add__input', 'christmas.css', 'xmas-add-sheet__bar', '17px'],
  ['people__password', 'browse.css', 'ee__stack', '24px'],
])('leaves the larger field .%s alone', (className, file, around, size) => {
  expect(sizeOf('input', className, file, around)).toBe(size);
});
