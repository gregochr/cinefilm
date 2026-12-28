// Compares the declarations two sets of CSS rules give, for the book fold's copies of the phone's rules.

// A longhand of a shorthand written with var() reads as empty: these name the shorthand it may have been written as.
const SHORTHANDS = [
  [/^(row|column)-gap$/, 'gap'],
  [/^background-/, 'background'],
  [/^border-.*radius$/, 'border-radius'],
  [/^border-(top|right|bottom|left)-/, 'border-$1'],
  [/^border-/, 'border'],
  [/^flex-/, 'flex'],
  [/^(top|right|bottom|left)$/, 'inset'],
  [/^padding-inline-/, 'padding-inline'],
  [/^padding-/, 'padding'],
  [/^margin-/, 'margin'],
];

/** A declaration as it can be compared. Throws where none can: two empty values would pass for the same. */
function written(style, property) {
  const names = SHORTHANDS.filter(([longhand]) => longhand.test(property)).map(([, name]) =>
    // `$1` is the side, the longhand's second word.
    name.replace('$1', property.split('-')[1]),
  );
  for (const name of [property, ...names]) {
    const value = style.getPropertyValue(name);
    if (value) return [name, value];
  }
  throw new Error(`no value to compare for ${property} in "${style.cssText}"`);
}

/**
 * `selector property` → value. `selectorOf` gives each selector the name it is compared under, or null to leave it
 * out. A later rule wins, as in the cascade.
 */
export function declarations(rules, selectorOf) {
  const found = new Map();
  for (const rule of rules) {
    // Each selector of a list on its own; a comma inside brackets is not between two of them.
    for (const part of rule.selectorText.split(/,(?![^(]*\))/)) {
      const selector = selectorOf(part.trim());
      if (selector === null) continue;
      for (const property of rule.style) {
        const [name, value] = written(rule.style, property);
        found.set(`${selector} ${name}`, value);
      }
    }
  }
  return found;
}

/** The `selector property` keys that `one` has and `other` has not. */
export const keysOnlyIn = (one, other) => [...one.keys()].filter((key) => !other.has(key));
