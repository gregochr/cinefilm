import { Link } from 'react-router-dom';
import { signInCopy as copy } from '../../state/viewers.js';

/** To do's entry for a run of refused sign-in tries, linking to People. It clears itself as the tries age out. */
export default function AdminTodoSignIns({ tries }) {
  return (
    <section className="admin__todo-group" aria-labelledby="admin-todo-signins">
      <div className="admin__todo-head">
        <h2 id="admin-todo-signins" className="admin__todo-heading">
          {copy.todoTitle}
        </h2>
        <p className="admin__todo-line">{copy.todoLine(tries)}</p>
        <Link to="/admin/people" className="admin__strip-link">
          {copy.todoLink}
        </Link>
      </div>
    </section>
  );
}
