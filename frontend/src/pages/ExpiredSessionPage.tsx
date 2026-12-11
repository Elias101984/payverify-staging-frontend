import { Link } from 'react-router-dom';
import ApplicationBrandReveal from '../components/ApplicationBrandReveal';

const ExpiredSessionPage = () => {
    return (
        <main className="container px-3 py-5 text-center">
            <ApplicationBrandReveal />
            <h1 className="h2 mt-4">Session Expired</h1>
            <p>Your session has expired. Please log in again to continue.</p>
            <Link className="btn btn-primary px-4 py-2" to="/login" replace>
                Back to sign in
            </Link>
        </main>
    );
};

export default ExpiredSessionPage;
