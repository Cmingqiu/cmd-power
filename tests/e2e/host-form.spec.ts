import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { chooseOption } from '../helpers/select'

// 反馈闭环：添加主机时任何「点了没反应」的输入（缺字段 / 主进程拒绝）都必须在弹窗内可见。
test('添加主机：缺地址或私钥路径时当场提示，不会静默什么都不发生', async () => {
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

    // 1) 空表单：直接提交（用户留空会走默认 root，但地址仍必须填写）
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('请填写地址')
    await expect(items).toHaveCount(0)

    // 2) 地址已填，但切到私钥认证却没填路径：以前会走到主进程校验，错误条被遮罩盖住 ⇒ 看起来毫无反应
    await dialog.getByLabel('地址').fill('only-address.example')
    await chooseOption(page, dialog.getByLabel('认证'), '私钥')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(alert).toContainText('请填写私钥路径')
    await expect(items).toHaveCount(0)

    // 3) 给全必填项（用户继续留空走默认 root）后成功入列，提示随之消失
    await chooseOption(page, dialog.getByLabel('认证'), '密码')
    await dialog.getByLabel('地址').fill('full-input.example')
    await dialog.getByLabel('密码', { exact: true }).fill('pw')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(items).toHaveCount(1, { timeout: 10_000 })
    await expect(dialog.getByRole('button', { name: /root@full-input\.example:22/ })).toBeVisible()
    await expect(alert).toHaveCount(0)

    // 4) 主进程拒绝（端口越界）也要在弹窗内可见：以前错误条被全屏遮罩盖住 ⇒ 看起来毫无反应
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

test('添加主机：用户留空默认使用 root，手填用户优先', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-host-default-user-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '主机' }).click()
    const dialog = page.getByRole('dialog', { name: '主机管理' })
    await expect(dialog).toBeVisible({ timeout: 15_000 })

    // 截图里的场景：地址和密码已填，用户栏只显示占位符 root。
    await dialog.getByLabel('地址').fill('default-user.example')
    await dialog.getByLabel('密码', { exact: true }).fill('pw')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(dialog.locator('.host-list__item')).toHaveCount(1, { timeout: 10_000 })
    await expect(dialog.getByRole('button', { name: /root@default-user\.example:22/ })).toBeVisible()
    await expect(dialog.getByRole('alert')).toHaveCount(0)

    await dialog.getByLabel('用户').fill('someone')
    await dialog.getByLabel('地址').fill('explicit-user.example')
    await dialog.getByLabel('密码', { exact: true }).fill('pw')
    await dialog.getByRole('button', { name: '添加主机' }).click()
    await expect(dialog.locator('.host-list__item')).toHaveCount(2, { timeout: 10_000 })
    await expect(dialog.getByRole('button', { name: /someone@explicit-user\.example:22/ })).toBeVisible()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
