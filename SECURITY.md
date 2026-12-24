# Security & privacy

Fish Core is a local-first, single-user DSH plugin. It is not a hosted
multi-tenant service and never should be exposed as one without adding auth,
tenant isolation and a security review.

## Never commit

- `.fish-core/fish-core.sqlite` (memories, private data)
- cookies / login files: `bilibili-auth.json`, Edge profiles
- your DSH session ids, bot ids, phone numbers, account ids
- logs, screenshots, transcripts, exported role bundles (`fish_export` includes
  private memories)
- `.env` files and any API keys

The checked-in `.gitignore` covers the common paths, but do not rely on it as
the only safeguard: inspect `git status` before every public push.

## Boundaries enforced by the code

- Memory scopes: `self`, `public`, `owner_private`, `contact_private`; the
  context builder filters by the requested audience. `owner_private` never
  enters public or contact context.
- Bilibili comments and the legacy `bili_publish upload` API use a DSH
  one-shot approval.
- Bilibili and Douyin web publishing default to `mode=draft`: upload, fill the
  form, then stop at the final submit button. The user must reply "现在发"
  before the confirm tool clicks it. A direct `mode=publish` is allowed only
  when the user explicitly says 「直接发布 / 不用停下审核 / 跳过确认直接发」;
  ordinary phrases like 「发个视频」 do not count.
- A `featureGate` blocks fish-core Bilibili and Douyin publish tools until the
  user chooses those modules with `fish_features`.
- Third-party plugin tools keep their own policies. Fish Core cannot disable
  tools registered by another DSH plugin (for example the original
  `dsh-douyin-browser-local` tools still exist in the host registry).

If you find a security or privacy issue, do not paste secrets or personal data
into a public issue. Contact the maintainer privately first.
