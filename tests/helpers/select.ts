import { expect, type Locator, type Page } from '@playwright/test'

/** 通过真实点击打开统一下拉并选择可见选项；浮层挂到 body，选项按全局 role 定位。 */
export async function chooseOption(page: Page, control: Locator, optionLabel: string): Promise<void> {
  await control.click()
  await expect(control).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('option', { name: optionLabel, exact: true }).click()
  await expect(control).toHaveAttribute('aria-expanded', 'false')
}
