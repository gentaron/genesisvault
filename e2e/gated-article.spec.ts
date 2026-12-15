import { expect, type Page, test } from '@playwright/test';

// Since adf78e25c the homepage limits discovery, while article HTML is static.
// The article API has its own independent authorization check.
async function thirdArticle(page: Page) {
  await page.goto('/');
  const cards = page.locator('.gv-post-item');
  await expect(page.locator('#locked-section')).toBeVisible();
  const href = await cards.nth(2).locator('a').getAttribute('href');
  if (!href || !href.startsWith('/posts/')) throw new Error('No third article');
  return { cards, href };
}

test.describe('Journey 3 — Archive listing and direct article access', () => {
  test('visitors see the two newest cards and the exact remaining count', async ({ page }) => {
    const { cards } = await thirdArticle(page);
    await expect(cards.nth(0)).toBeVisible();
    await expect(cards.nth(1)).toBeVisible();
    await expect(cards.nth(2)).toBeHidden();
    await expect(page.locator('.gv-post-item:visible')).toHaveCount(2);
    await expect(page.locator('#locked-count')).toHaveText(String((await cards.count()) - 2));
  });

  test('the direct URL renders the article without fetching its API', async ({ page }) => {
    const { href } = await thirdArticle(page);
    const calls: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/article/')) calls.push(req.url());
    });
    const response = await page.goto(href);
    expect(response?.status()).toBe(200);
    expect(await response?.text()).toContain('id="post-content"');
    await expect(page.locator('#post-content .prose-custom')).toBeVisible();
    await expect(page.locator('#post-content .prose-custom')).toHaveText(/\S/);
    expect(calls).toEqual([]);
  });

  test('the same archive entry still requires payment via API', async ({ page, request }) => {
    const { href } = await thirdArticle(page);
    const slug = href.slice('/posts/'.length).replace(/\/$/, '');
    const response = await request.get('/api/article/' + slug);
    expect(response.status()).toBe(402);
  });
});
