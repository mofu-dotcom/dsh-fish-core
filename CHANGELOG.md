# Changelog

## 1.0.0 — 2026-12-22

First public-ready milestone.

- Fish Core: local SQLite character, 4 scoped memory levels, MBTI style layer,
  style contract, automatic onboarding, export bundle.
- 20 self-written DSH tools: 11 `fish_*` (including `fish_features` and
  `fish_publish_form`), 7 `bili_*`, and 2 self-built Douyin publish tools.
- Bilibili browser-free API adapter: browse, QR login, comments, subtitles,
  local SenseVoice ASR, read-only inbox, UPOS upload with readback.
- Pre-publish forms for Bilibili and Douyin, fields based on their real
  creator interfaces; marks what is automated and what is manual.
- First-run feature selector: `接入移动端 / B站 / 抖音` stored in FishCore
  settings; Bilibili and Douyin fish-core tools are gated until enabled.
- New-user session title is chosen randomly from 11 friendly names (for
  example 「和鱼的日常」「鱼缸里的日常」「小鱼在吗」).
- Self-built Douyin publisher (`fish_douyin_upload`) using a visible Edge
  profile over CDP, plus `fish_douyin_verify_sms` for the platform's SMS check.
- 34 automated checks across 5 test files.

## Pre-1.0 history

Development passed through v0.3 Bilibili browsing, v0.4 subtitles, v0.5
Bilibili upload, v0.6 local ASR, v0.7 inbox, v0.8 external memory bridge and
v0.8.1 style contract. See local development notes in the maintainer's
workspace; only the sanitized documents are part of this repository.

