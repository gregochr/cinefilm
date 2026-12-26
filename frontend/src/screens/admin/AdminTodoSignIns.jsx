import { Link } from 'react-router-dom';
import { signInCopy as copy } from '../../state/viewers.js';

/** To do's entry for a run of refused sign-in tries, linking to People. It clears itself as the tries age out. */
export default function AdminTodoSignIns({ tries }) {
  return (
    <section className="admin__group" aria-labelledby="admin-todo-signins">
      <div className="admin__group-head">
        <h2 id="admin-todo-signins" className="admin__group-title">
          {copy.todoTitle}
        </h2>
      </div>
      <div className="admin__group-body">
        <p className="admin__row-line">{copy.todoLine(tries)}</p>
        <Link to="/admin/people" className="admin__strip-link">
          {copy.todoLink}
        </Link>
      </div>
    </section>
  );
}
