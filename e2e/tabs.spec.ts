import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * One game against the bots open in two tabs of one browser (KUB-26): the tab left behind says
 * so and takes no moves, and playing on there starts from the other tab's latest move.
 */

const notice = (page: Page) => page.getByRole('dialog', { name: 'Playing in another tab' });

const newSet = (page: Page) => page.locator('.table [data-drop="new-set"]');

/** Plays the first tile of the rack as a set of its own: a move, saved, in the middle of a turn. */
async function playOne(page: Page): Promise<void> {
  await page.locator('.rack .tile').first().click();
  await newSet(page).click();
}

test('a second tab cannot play over the first one', async ({ context }) => {
  const one = await context.newPage();
  await one.goto('/');
  await one.getByRole('button', { name: 'Play now' }).click();
  await expect(one.locator('.rack .tile')).toHaveCount(14);

  const two = await context.newPage();
  await two.goto('/');
  await expect(two.locator('.rack .tile')).toHaveCount(14);
  // Opening the game a second time takes it from nobody.
  await expect(notice(one)).toHaveCount(0);

  await playOne(one);
  await expect(one.locator('.rack .tile')).toHaveCount(13);
  await expect(notice(two)).toBeVisible();
  await expect(notice(one)).toHaveCount(0);

  await two.getByRole('button', { name: 'Play here' }).click();
  await expect(two.locator('.rack .tile')).toHaveCount(13);
  await expect(notice(two)).toHaveCount(0);

  await playOne(two);
  await expect(two.locator('.rack .tile')).toHaveCount(12);
  await expect(notice(one)).toBeVisible();
  await one.reload();
  await expect(one.locator('.rack .tile')).toHaveCount(12);
});
