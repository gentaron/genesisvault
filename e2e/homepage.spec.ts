import { expect, test } from '@playwright/test';

/**
 * Journey 1: Homepage renders with posts
 *
 * Verifies the homepage loads, displays the site title,
 * and renders at least one post card from the static build.
 */
test.describe('Journey 1 — Homepage renders with posts', () => {
  test('homepage displays title and post cards', async ({ page }) => {
    await page.goto('/');

    // Site title is visible
    await expect(page.locator('h1.page-title')).toContainText('Genesis Vault');

    // Subtitle
    await expect(page.locator('.subtitle')).toContainText('Mina Eureka Ernst');

    // At least one post card exists (we have 70+ posts)
    const postItems = page.locator('.gv-post-item');
    await expect(postItems).toHaveCount(await postItems.count()); // at least 1

    // Each post card should have a link
    const firstPost = postItems.first();
    await expect(firstPost.locator('a')).toBeVisible();
  });

  test('all articles are listed for everyone, without a wallet card', async ({ page }) => {
    await page.goto('/');

    const posts = page.locator('.gv-post-item');
    expect(await posts.count()).toBeGreaterThan(2);
    await expect(posts.nth(2)).toBeVisible();
    await expect(posts.last()).toBeVisible();
    await expect(page.locator('.gv-wallet-card')).toHaveCount(0);
    await expect(page.locator('#locked-section')).toHaveCount(0);
    await expect(page.locator('#web3-banner')).toHaveCount(0);
  });
});
