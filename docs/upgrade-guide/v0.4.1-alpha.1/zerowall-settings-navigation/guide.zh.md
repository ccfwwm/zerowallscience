---
kind: upgrade-guide
description: "ZeroWall 将两个独立的技能设置入口合并为专题筛选，并将 CellGemma 移出云账户面板。"
---

# ZeroWall 设置导航

[English](guide.md) | 中文

## 变更

ZeroWall 技能插件不再将 `zerowall-research-integrity` 和 `zerowall-science-research` 注册为独立的设置页或插件入口。指向这两个标识的链接需要改到共用的技能管理页。云账户面板中的算力配置也已移到独立设置页。

## 迁移

1. 若自定义集成通过 `settings/open-section` 打开任一旧专题，将目标改为 `zerowall-skills`。打开**设置 → Skills 管理**，选择**科研诚信**或 **DeepMind 科学研究**，核对项目范围与已启用的技能。
2. 打开**设置 → CellGemma 算力服务**（`zerowall-cellgemma`），核对已保存的算力配置。原有配置无需转换。
