# contract-redline-audit

零依赖本地命令行合同红线体检工具（Node.js 18+）：基于 **12 条确定性风险条款检测规则**、**6 项正向保护检查** 与 **关键数字条款提取**，离线审查自由职业 **SOW / MSA**、**NDA** 与**租赁合同**（`.txt` / `.md`），并输出终端摘要、JSON 或防注入 Markdown 修改备忘录（Redline Memo）。

**0 字节上传、0 第三方依赖、无 AI 幻觉，100% 本地离线运行。**

> [English README](./README.md)

## 快速开始

```bash
# 终端摘要输出
node bin/audit.mjs contract.md

# 生成防 HTML/公式注入的 Markdown 修改建议备忘录
node bin/audit.mjs --md contract.md > redline-memo.md

# 输出 JSON（适合脚本或 CI 卡口）
node bin/audit.mjs --json contract.md
```

**退出码：**
- `0` — 未命中高危（`HIGH`）条款
- `1` — 命中至少 1 项高危（`HIGH`）条款
- `2` — 参数错误、文件不可读或输入为二进制/PDF 文件

## 检测范围

### 12 条常见风险条款检测
1. 知识产权单方转让 / 吞并背景 IP（`high`）
2. 无限责任 / 缺少赔偿上限（`high`）
3. 单方 / 无上限赔偿担保（`high`）
4. 自动续约与长提前通知陷阱（`medium` / 提前 ≥60 天升级为 `high`）
5. 宽泛竞业限制（`high`）
6. 过宽招揽限制（`medium`）
7. 付款账期陷阱：Net 60–180、背靠背付款（pay-when-paid）、单方涨价/高额滞纳金（`medium` / 背靠背为 `high`）
8. 无补救期即时解约 / 不结已完成工作量费用（`high`）
9. 永久保密或缺少标准豁免（`medium`）
10. 强制仲裁 / 弃权 / 远端管辖（`medium`）
11. 单方随时修改条款（`high`）
12. 自由职业者排他 / 全职锁定（`medium`）

### 6 项正向保护检查
- 背景 / 先前 IP 保留豁免
- 明确责任上限
- 常规短账期（Net 10–30 / 见票即付）
- 违约通知与补救期
- 含标准豁免的双向保密
- 需双方书面签署方可修改

### 关键条款提取与安全导出
- 自动提取金额、账期、通知/补救窗口、期限、日期与百分比。
- Markdown 导出对合同原文与文件名执行转义：转义 HTML 标签、`javascript:`/`vbscript:`/`data:` 协议、反引号、方括号、换行与表格竖线，并对 `= + - @` 开头的表格单元格加 `'` 前缀，防止电子表格公式注入。

## 运行测试

```bash
npm test
```

## 想在浏览器里直接拖入数字 PDF 审查？

若你的合同是数字 `.pdf`，可直接使用 100% 浏览器本地离线运行（0 字节上传）的网页端工具：[LocalStatement Contract Risk Auditor](https://localstatement.p3ngsam.com/contract-check/)。

> **免责声明：** 本工具为确定性条款模式核对清单，**不构成法律意见（NOT legal advice）**。签署或发送修订文本前，请务必咨询持牌律师。

## License

MIT — Copyright (c) 2026 P3ngSam
