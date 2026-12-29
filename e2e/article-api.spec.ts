import { expect, test } from '@playwright/test';

/** Journey 4: 記事の API は、Cookie なしで過去の記事を返す（ADR-0025） */
test.describe('Journey 4 — Article API', () => {
  test('returns an older article without a cookie', async ({ request }) => {
    const response = await request.get('/api/article/2026-05-04-post-6dva8d');
    expect(response.status()).toBe(200);
    expect((await response.text()).length).toBeGreaterThan(200);
  });

  test('API rejects POST method on article endpoint', async ({ request }) => {
    const response = await request.post('/api/article/test-slug');
    expect(response.status()).toBe(405);
  });

  test('API returns 400 for missing slug', async ({ request }) => {
    const response = await request.get('/api/article/');
    expect([400, 404]).toContain(response.status());
  });
});
