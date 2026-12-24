# Changelog

## 1.0.0 — 2026-12-25

First public-ready milestone.

- Fish Core: local SQLite character, 4 scoped memory levels, MBTI style layer,
  style contract, automatic onboarding, export bundle.
- 23 self-written DSH tools: 11 fish/feature/form tools, 7 Bilibili API tools,
  2 Bilibili web-publish tools, and 3 Douyin publish tools.
- Bilibili: browse, QR login, comments, subtitles, local SenseVoice ASR,
  read-only inbox, UPOS upload/readback, and a visible-browser web publish flow.
- Douyin: self-built publisher using a visible Edge profile over CDP
  (`fish_douyin_upload`, `fish_douyin_confirm_publish`,
  `fish_douyin_verify_sms`), with SMS follow-up and description/topic merging.
- Fixed A-version publish questionnaire: a copy-and-fill form in a Markdown
  text block, one field per line. Video filename/path, title, tags/topics and
  description come first; Douyin's separate "add tag" field was removed.
- Prepare-then-confirm is the default for both Bilibili and Douyin web
  publishing: `mode=draft` only; the agent reports "ready" and asks whether to
  publish. Only an explicit "直接发布/不用停下审核" means direct publish.
- First-run feature selector: 「接入移动端 / B站 / 抖音」 stored in FishCore
  settings; Bilibili and Douyin fish-core tools are gated until enabled.
- New-user session title is chosen randomly from 11 friendly names (for
  example 「和鱼的日常」「鱼缸里的日常」「小鱼在吗」).
- 37 automated checks across 5 test files.

## Pre-1.0 history

Development passed through v0.3 Bilibili browsing, v0.4 subtitles, v0.5
Bilibili upload, v0.6 local ASR, v0.7 inbox, v0.8 external memory bridge and
v0.8.1 style contract. See local development notes in the maintainer's
workspace; only the sanitized documents are part of this repository.
