import { Link } from 'react-router-dom';
import { Empty } from '../ui/kit';

export default function NotFound() {
  return (
    <div className="card">
      <Empty icon="search" title="Page not found" body="That page does not exist or the record has been removed." action={<Link to="/dashboard" className="btn-primary">Go to dashboard</Link>} />
    </div>
  );
}
