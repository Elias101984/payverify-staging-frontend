import { StaticRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import ExpiredSessionPage from './ExpiredSessionPage';

jest.mock('../components/ApplicationBrandReveal', () => () => <img alt="PayVerify" />);

test('asks the user to log in again when the session expires', () => {
  const markup = renderToStaticMarkup(<StaticRouter location="/expired"><ExpiredSessionPage /></StaticRouter>);
  expect(markup).toContain('Session Expired');
  expect(markup).toContain('href="/login"');
  expect(markup).toContain('Back to sign in');
  expect(markup).toContain('alt="PayVerify"');
  expect(markup).toContain('Please log in again to continue.');
});
