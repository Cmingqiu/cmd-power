import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

// 反馈闭环：添加主机时任何「点了没反应」的输入（缺字段 / 主进程拒绝）都必须在弹窗内可见。
test('添加主机：字段不全会当场提示，不会静默什么都不发生', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-host-form-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      // 隔离家目录：这里只验证表单反馈，不引入 ~/.ssh/config 导入条目。
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '主机' }).click()
    const dialog = page.getByRole('dialog', { name: '主机管理' })
    await expect(dialog).toBeVisible({ timeout: 15_000 })

    const alert = dialog.getByRole('alert')
    const items = dialog.locator('.host-list__item')

    // 1) 空表单：直接提交
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('请填写地址和用户')
    await expect(items).toHaveCount(0)

    // 2) 只填地址
    await dialog.getByLabel('地址').fill('only-address.example')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('请填写地址和用户')
    await expect(items).toHaveCount(0)

    // 3) 切到私钥认证却没填路径：以前会走到主进程校验，错误条被遮罩盖住 ⇒ 看起来毫无反应
    await dialog.getByLabel('用户').fill('someone')
    await dialog.getByLabel('认证').selectOption('privateKey')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('请填写私钥路径')
    await expect(items).toHaveCount(0)

    // 4) 给全必填项后成功入列，提示随之消失
    await dialog.getByLabel('认证').selectOption('password')
    await dialog.getByLabel('地址').fill('full-input.example')
    await dialog.getByLabel('密码', { exact: true }).fill('pw')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(items).toHaveCount(1, { timeout: 10_000 })
    await expect(dialog.getByRole('button', { name: /full-input\.example/ })).toBeVisible()
    await expect(alert).toHaveCount(0)

    // 5) 主进程拒绝（端口越界）也要在弹窗内可见：以前错误条被全屏遮罩盖住 ⇒ 看起来毫无反应
    await dialog.getByLabel('地址').fill('bad-port.example')
    await dialog.getByLabel('用户').fill('someone')
    await dialog.getByLabel('端口').fill('70000')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('E_BAD_INPUT')
    await expect(items).toHaveCount(1)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
