# system-metrics Specification

## Purpose

在窗口底部放一条极简状态栏，只回答三个问题：当前链路有多快、本机 CPU 与内存是否吃紧；数据必须真实、口径清楚，异常时用颜色提示，正常时保持安静。

## Requirements
### Requirement: 指标内容与位置

状态栏 MUST 只显示网络延迟、CPU 占用与内存占用三项，MUST NOT 显示 Shell 类型、运行时版本、Git 状态或其他开发环境信息；三项 MUST 右对齐，使用小尺寸文字与线性图标，项之间用留白或低对比分隔线；状态栏 MUST 与主界面底色融合，MUST NOT 成为高对比色块。

#### Scenario: 只有三项指标
- **WHEN** 状态栏渲染完成
- **THEN** 其中只有网络、CPU、内存三项数据
- **AND** 左侧区域不出现其他信息

### Requirement: 采集口径与频率

CPU 与内存 MUST 取整机口径：CPU 为采样窗口内的整机使用率，内存为已用与总量的比值。网络延迟 MUST 只针对当前活动 SSH 会话，在既有连接上做一次轻量命令往返计时；本地会话 MUST 显示 `—`，MUST NOT 探测外部目标来伪造数据。采样间隔 MUST 不低于 2 秒，网络探测 MUST 有短超时与缓存，失败 MUST NOT 阻塞其他指标。

#### Scenario: SSH 会话显示往返延迟
- **WHEN** 当前活动会话是已连接的 SSH 会话
- **THEN** 网络项显示该连接的往返耗时（毫秒）

#### Scenario: 本地会话不伪造网络数据
- **WHEN** 当前活动会话是本地终端
- **THEN** 网络项显示 `—`，且应用不向外部发起探测

#### Scenario: 采样失败不影响其他项
- **WHEN** 网络探测超时
- **THEN** 网络项显示 `—`，CPU 与内存继续正常刷新

### Requirement: 阈值与着色

三项指标 MUST 按以下阈值分级着色：网络 <50ms 正常、50–150ms 警告、>150ms 异常；CPU <70% 正常、70–90% 警告、>90% 异常；内存 <75% 正常、75–90% 警告、>90% 异常。正常状态 MUST 使用中性色或低饱和青绿，警告 MUST 使用琥珀色，异常 MUST 使用珊瑚红；同一时刻 MUST NOT 出现大面积高亮。

#### Scenario: 正常状态保持安静
- **WHEN** 三项指标都在正常区间
- **THEN** 数值使用中性色或低饱和青绿，不出现琥珀或珊瑚

#### Scenario: 越界才变色
- **WHEN** CPU 达到 75%
- **THEN** CPU 数值变为琥珀色，其余两项保持原色

#### Scenario: 异常使用珊瑚红
- **WHEN** 内存使用率达到 95%
- **THEN** 内存数值变为珊瑚红

### Requirement: 数值格式

网络延迟 MUST 以毫秒整数显示；CPU MUST 以百分比整数显示；内存 MUST 以「已用 / 总量 GB」显示且保留一位小数。数值 MUST 使用等宽数字（tabular numerals），刷新时 MUST NOT 引起布局抖动。

#### Scenario: 内存格式
- **WHEN** 整机内存为 16GB 且已用 4.8GB
- **THEN** 内存项显示 `4.8 / 16 GB`

#### Scenario: 刷新不抖动
- **WHEN** 数值从两位数变为三位数
- **THEN** 状态栏布局位置不发生变化

### Requirement: 失败降级

任一指标取不到时 MUST 显示 `—` 并使用中性色；MUST NOT 弹出错误、MUST NOT 中断采样循环、MUST NOT 让状态栏整体消失。

#### Scenario: 指标暂不可用
- **WHEN** 主进程暂时无法读取系统指标
- **THEN** 对应项显示 `—`，其他项照常刷新

