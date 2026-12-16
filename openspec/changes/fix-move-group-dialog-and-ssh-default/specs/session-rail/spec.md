## REMOVED Requirements

### Requirement: 会话默认分组

**Reason**: 默认分组不再沿用最近分组或 SSH 主机名，改为固定的本地 `Local`、SSH `SSH` 规则，避免不同主机的新会话都落进同一个 IP 分组。

**Migration**: 无需数据迁移；已在旧分组中的会话保持原分组，可按需通过「移动到分组」调整。新建会话留空分组时按新规则归入 `Local` 或 `SSH`；旧 `settings.json` 中的 `recentGroups` 字段被忽略。

## ADDED Requirements

### Requirement: 会话默认分组规则

新建会话未显式指定分组时，本地终端 MUST 归入 `Local`，SSH 会话 MUST 归入 `SSH`；SSH 会话 MUST NOT 以主机名或 IP 作为默认分组。新建会话的界面 MUST 允许输入分组名，分组输入 MUST 默认留空且 MUST NOT 预填最近使用的分组；显式输入的分组 MUST 优先于默认值。

#### Scenario: SSH 会话默认归入 SSH

- **WHEN** 用户在新建会话界面不填写分组并连接一台 SSH 主机
- **THEN** 该会话归入 `SSH` 分组
- **AND** 不出现以该主机名或 IP 命名的自动分组

#### Scenario: 本地终端默认归入 Local

- **WHEN** 用户首次启动应用并自动创建本地终端
- **THEN** 该会话位于 `Local` 分组

#### Scenario: 本地终端新建时留空归入 Local

- **WHEN** 用户在新建会话界面不填写分组并创建本地终端
- **THEN** 该终端归入 `Local` 分组

#### Scenario: 显式输入的分组优先

- **WHEN** 用户在新建会话界面填写 `Backend` 后创建会话
- **THEN** 该会话归入 `Backend` 分组

#### Scenario: 不再预填或沿用最近分组

- **WHEN** 用户上一次在 `Frontend` 分组创建过会话，再次打开新建会话界面
- **THEN** 分组输入为空，不预填 `Frontend`
- **AND** 留空创建的新会话按来源归入 `Local` 或 `SSH`，而不是 `Frontend`

### Requirement: 移动分组弹框的模态层

通过会话栏右键菜单打开的「移动到分组」弹框 MUST 以覆盖整个应用窗口的模态层呈现；遮罩 MUST 铺满视口，弹框主体 MUST NOT 被会话栏、终端或文件面板裁剪或遮挡，分组输入框与取消、移动按钮 MUST 完整可见且可操作。

#### Scenario: 弹框不被工作区遮挡

- **WHEN** 用户右键点击会话行并选择「移动到分组…」
- **THEN** 弹框遮罩覆盖整个应用窗口，而不是只覆盖会话栏宽度
- **AND** 弹框主体、分组输入框、取消与移动按钮完整可见，不被会话栏、终端或文件面板遮挡或裁剪

#### Scenario: 从弹框完成移动

- **WHEN** 用户在「移动到分组」弹框输入新的分组名并点击「移动」或按 Enter
- **THEN** 会话移动到新分组，原分组与新分组的计数同步更新
- **AND** 弹框关闭

#### Scenario: 取消关闭弹框

- **WHEN** 用户在「移动到分组」弹框点击「取消」
- **THEN** 弹框关闭
- **AND** 会话仍留在原分组
