import Meta from '../../components/Meta.jsx';
import { rowTitle } from '../../state/adminTodo.js';

/**
 * A row's title with its year muted (AR1); a year that is only a guess carries a question mark. `line` is the parts of
 * the line under it. `titleId` is the title's id, so the row's buttons can name their film with `aria-describedby`.
 */
export default function RowText({ row, line, titleId }) {
  const { title, year } = rowTitle(row);
  return (
    <div className="admin__todo-text">
      <Meta
        as="p"
        id={titleId}
        className="admin__todo-title"
        parts={[title, year ? <span className="admin__todo-year">{year}</span> : null]}
      />
      <Meta as="p" className="admin__todo-line" parts={line} />
    </div>
  );
}
