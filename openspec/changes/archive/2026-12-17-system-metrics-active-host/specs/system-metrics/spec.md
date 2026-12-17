## MODIFIED Requirements

### Requirement: 采集口径与频率

CPU 与内存 MUST 取「当前主机整机指标」：当前活动会话是已连接的 SSH 会话时，取该会话所连接目标服务器（不是跳板机）的整机 CPU 与内存；当前活动会话是本地终端或无会话时，取本机整机指标。整机口径指 CPU 为采样窗口内整机使用率、内存为整机已用与总量的比值；远端内存已用 MUST 按「总量 − 可用」计算（Linux 取 `MemTotal − MemAvailable`，可回收缓存不计入已用）。网络延迟 MUST 保持原口径：只针对当前活动 SSH 会话，在既有连接上做一次轻量命令往返计时；本地会话 MUST 显示 `—`，MUST NOT 探测外部目标来伪造数据。CPU 与内存的采样间隔 MUST 不低于 2 秒。采样失败 MUST NOT 阻塞其他指标。

#### Scenario: SSH 会话显示往返延迟
- **WHEN** 当前活动会话是已连接的 SSH 会话
- **THEN** 网络项显示该连接的往返耗时（毫秒）

#### Scenario: 本地会话不伪造网络数据
- **WHEN** 当前活动会话是本地终端
- **THEN** 网络项显示 `—`，且应用不向外部发起探测

#### Scenario: 采样失败不影响其他项
- **WHEN** 网络探测超时
- **THEN** 网络项显示 `—`，CPU 与内存继续正常刷新

#### Scenario: SSH 会话显示目标服务器整机指标
- **GIVEN** 当前活动页签是已连接的 SSH 会话，目标为 Linux 服务器
- **WHEN** 远端采样成功
- **THEN** CPU 与内存显示该目标服务器的整机值，不是本机值
- **AND** Network 仍显示该 SSH 会话上的往返耗时

#### Scenario: 本地会话显示本机整机指标
- **GIVEN** 当前活动页签是本地终端或无会话
- **WHEN** 本地采样成功
- **THEN** CPU 与内存显示本机整机值
- **AND** 不向任何远端发起采样

### Requirement: 失败降级

任一指标取不到时 MUST 显示 `—` 并使用中性色；MUST NOT 弹出错误、MUST NOT 中断采样循环、MUST NOT 让状态栏整体消失。远端采样按单项降级：远端 `/proc/stat` 可取而 `/proc/meminfo` 不可取时 CPU 继续显示真实值、内存显示 `—`，反之亦然。当前活动 SSH 页签处于连接中、已断开或连接失败时，CPU 与内存 MUST 显示 `—`，MUST NOT 回退为本机值；切回本地后才恢复显示本机值。

#### Scenario: 指标暂不可用
- **WHEN** 主进程暂时无法读取系统指标
- **THEN** 对应项显示 `—`，其他项照常刷新

#### Scenario: SSH 未连接或已断开
- **GIVEN** 当前活动页签是 SSH，状态为连接中、已断开或失败
- **THEN** CPU 与内存显示 `—`，不显示本机值
- **AND** 连接恢复后重新开始远端采样

#### Scenario: 远端单项缺失
- **WHEN** 远端采样只返回了可解析的 `/proc/stat`，`/proc/meminfo` 缺失或没有 `MemAvailable`
- **THEN** CPU 显示远端整机使用率，内存显示 `—`

## ADDED Requirements

### Requirement: 远端 Linux 采样约束

远端 CPU/内存采样 MUST 仅针对当前活动且已连接的 SSH 会话，并复用该会话已有连接；MUST NOT 新建连接或轮询非活动会话、后台标签页。SSH 时每 2 秒至多一次轻量 exec 读取远端 `/proc/stat` 与 `/proc/meminfo`；MUST NOT 在远端 sleep 等待采样窗口。CPU MUST 由主进程保存相邻两次有效快照差分，首份快照仅为基线（CPU 显示 `—`，内存可先显示）。采样超时（约 1.5 秒）时本轮作废、下一轮重试，MUST NOT 并发堆叠。远端口径首版 MUST 只支持 Linux；非 Linux 或读不到 `/proc` 的远端，取不到的项 MUST 显示 `—` 并继续重试，MUST NOT 回退成本机值。

#### Scenario: SSH 采样复用已有连接
- **GIVEN** 当前活动页签是已连接的 SSH 会话
- **WHEN** 到下一次 2 秒采样点
- **THEN** 在该会话已有连接上执行一次读取 `/proc/stat` 与 `/proc/meminfo` 的轻量 exec
- **AND** 不新建 SSH 连接，不为非活动页签采样

#### Scenario: 远端首轮只有内存、CPU 待基线
- **GIVEN** 刚切到一台之前未采样的已连接 SSH 主机
- **WHEN** 第一轮远端采样返回 `/proc/stat` 与 `/proc/meminfo`
- **THEN** 内存显示该主机的已用 / 总量，CPU 显示 `—`
- **AND** 下一轮采样成功后 CPU 显示该主机的使用率

#### Scenario: 超时作废且不堆叠
- **GIVEN** 一次远端采样已经超时（约 1.5 秒）
- **WHEN** 下一轮采样时间到
- **THEN** 本轮重新发起一次采样，且同一时刻至多只有一次远端 CPU/内存采样在途

#### Scenario: 非 Linux 远端降级
- **GIVEN** 当前活动 SSH 主机的远端读不到 `/proc/stat` 或 `/proc/meminfo`（例如 Windows OpenSSH）
- **WHEN** 采样返回不支持的输出
- **THEN** 取不到的 CPU / 内存项显示 `—`
- **AND** 不显示本机值，下一轮继续重试

### Requirement: 指标归属与切换

状态栏 CPU 与内存 MUST 始终属于当前活动页签的主机：已连接 SSH 时为目标服务器，其余为本机。切换活动页签时，渲染层 MUST 立即丢弃属于旧来源或在途的过期指标更新，MUST NOT 把本机或上一台服务器的数值显示在新来源下；切到 SSH 页签后，在第一份有效远端读数到达前 CPU/内存显示 `—`。同一主机的多个已连接 SSH 页签之间切换 MUST 保持 CPU/内存连续（不清空、不闪 `—`），只有主机变化时才重新取样。切回本地 MUST 立即恢复本机读数。状态栏三项的标签、右对齐布局、阈值、颜色与数值格式保持不变。CPU 与内存的值 MUST 带原生悬停提示标明整机指标的归属（如「来自 192.168.1.5 的整机指标」；本机为「来自本机的整机指标」）；Network 不加归属提示。

#### Scenario: 切换来源先清空旧值
- **GIVEN** 本地终端显示着本机 CPU 与内存
- **WHEN** 用户切到一台 SSH 页签且该会话已连接
- **THEN** 旧的本机 CPU/内存立即消失并显示 `—`
- **AND** 远端第一份有效读数到达后才显示该服务器的数值

#### Scenario: 同一主机多页签切换连续
- **GIVEN** 同一台已连接 SSH 主机开着两个页签，均已有远端 CPU/内存读数
- **WHEN** 用户在这两个页签之间切换
- **THEN** CPU 与内存保持原有数值，不清空、不闪 `—`

#### Scenario: 切到另一台主机重新取样
- **WHEN** 用户从 SSH 主机 A 的页签切到 SSH 主机 B 的页签
- **THEN** A 的 CPU/内存立即被清空为 `—`，不会显示在 B 之下
- **AND** B 的首份有效远端读数到达后显示 B 的数值

#### Scenario: 旧来源的在途更新被忽略
- **GIVEN** 活动页签已切到另一来源，但主进程仍发来上一来源的 `metrics:update`
- **WHEN** 渲染层收到该更新
- **THEN** 状态栏不显示其中数值，继续显示当前来源的 `—` 或有效读数

#### Scenario: CPU 与内存的归属悬停提示
- **GIVEN** 当前活动 SSH 页签的目标地址是 `192.168.1.5`
- **WHEN** 用户悬停 CPU 或内存数值
- **THEN** 显示「来自 192.168.1.5 的整机指标」
- **AND** 本地会话时悬停显示「来自本机的整机指标」
- **AND** Network 没有归属提示、三项标签与布局不变
