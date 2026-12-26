// Title and year text. A film whose year is unknown (the API sends `year: null`) shows no year and no separator.

/** The parts of a caption: the title and the year, or the title alone when the year is unknown. */
export function captionParts(title, year) {
  return year ? [title, year] : [title];
}

/** "Heat, 1995" for an accessible label, "Heat" when the year is unknown. */
export function labelTitle(title, year) {
  return year ? `${title}, ${year}` : title;
}
