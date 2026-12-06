import { renderToStaticMarkup } from 'react-dom/server';
import ExpiredSessionPage from './ExpiredSessionPage';

test('asks the user to log in again when the session expires', () => {
  const markup = renderToStaticMarkup(<ExpiredSessionPage />);
  expect(markup).toContain('Session Expired');
  expect(markup).toContain('Please log in again to continue.');
});
