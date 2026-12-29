import { expect, test } from '@playwright/test';

/** Journey 3: 過去の記事も、ログインなしで最後まで読める（ADR-0025） */
test.describe('Journey 3 — Older articles are free to read', () => {
  for (const pick of ['third', 'last'] as const) {
    test(`${pick} post shows its body and can be indexed`, async ({ page }) => {
      await page.goto('/');
      const items = page.locator('.gv-post-item');
      const item = pick === 'third' ? items.nth(2) : items.last();
      await page.goto((await item.locator('a').first().getAttribute('href')) as string);

      await expect(page.locator('#post-content')).toBeVisible();
      expect((await page.locator('#post-content').innerText()).length).toBeGreaterThan(100);
      await expect(page.locator('.gv-gate-title')).toHaveCount(0);
      await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);
    });
  }
});
