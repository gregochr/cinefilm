// Compares the declarations two sets of CSS rules give, for the book fold's copies of the phone's rules.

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
        const value = rule.style.getPropertyValue(property);
        // A side of a shorthand written with var() reads as empty: the shorthand is kept, as it is written.
        const name = value ? property : property.replace(/-(top|right|bottom|left)$/, '');
        found.set(`${selector} ${name}`, rule.style.getPropertyValue(name));
      }
    }
  }
  return found;
}

/** The `selector property` keys that `one` has and `other` has not. */
export const keysOnlyIn = (one, other) => [...one.keys()].filter((key) => !other.has(key));
