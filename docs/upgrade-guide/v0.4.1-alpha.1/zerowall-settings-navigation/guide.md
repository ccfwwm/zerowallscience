---
kind: upgrade-guide
description: "ZeroWall replaces two skills section IDs with topic filters and moves CellGemma out of the cloud account panel."
---

# ZeroWall settings navigation

English | [中文](guide.zh.md)

## Change

The ZeroWall Skills plugin no longer registers `zerowall-research-integrity` and `zerowall-science-research` as separate settings sections or plugin entries. Links targeting either ID need the shared Skills section. The cloud account panel now keeps compute settings in a separate section.

## Migration

1. Change custom `settings/open-section` calls for either former topic to `zerowall-skills`. Open **Settings → Skills** and select **Research integrity** or **DeepMind science research**. Check the project scope and enabled skills.
2. Open **Settings → CellGemma compute** (`zerowall-cellgemma`) to verify your saved compute settings. Existing values need no conversion.
