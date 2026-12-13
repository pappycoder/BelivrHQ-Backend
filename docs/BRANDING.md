# Selected BelivrHQ identity

The selected identity is **Shared Thread / Prayer + Church**, sourced from the supplied `BelivrHQ-Brand-Kit-Prayer-Church` folder. Each project owns a local copy of its selected masters and runtime files in `src/assets/brand`. `selection.json` records source paths and SHA-256 hashes.

## Choices

- Use the outlined **wordmark** in public/account headers, footers, the expanded admin identity, company emails and platform document headers.
- Use the **structural B** in compact workspace navigation, collapsed admin navigation, browser favicons and install/app icons.
- Use **full colour** (deep teal `#06494A`, mint `#53CBB2`) on light surfaces; use the **reversed** white-and-mint artwork on dark surfaces. Never approximate the wordmark with typed text or recolour the images with CSS filters.
- The combined lockup is retained locally for placements that need a separate symbol and name. The normal UI wordmark already incorporates the symbol as its initial B.

## Regeneration

Run `npm run brand:generate` in this project. It reads the local `masters/` SVG files and creates PNG derivatives with Sharp. It does not require the original external kit folder or another checkout. The web command also rebuilds social images and the support handoff ZIP. Runtime images, favicons and PNG document headers are generated locally. ICO entries use RGBA PNG data for Next's decoder.

The short reveal and poster are available under `public/brand/motion` in the web and admin projects. The complete delivery animation remains in the supplied kit. Fonts in the web app use its existing licensed local Inter, Inter Tight and Fraunces files; admin uses local Inter and Inter Tight with their licences. Document body fonts retain multilingual coverage; the brand wordmark itself is outlined artwork.

## Integration

Web `BrandLogo` follows the saved light/dark app theme by default. Its explicit reversed tone is for navigation tiles that stay dark in both themes. Workspace custom accent preferences remain available; they do not recolour the logo. Admin selects its wordmark/symbol according to the actual panel surface. Browser metadata supplies light and dark favicons.

Backend PDF headers embed the local reversed wordmark. Company email headers use the selected full-colour wordmark on a stable white plate, with readable alt text when images are blocked. Their image URL is served by the web app. Existing church-owned export names and logos remain authoritative for church-branded documents.

## Verification

Local production builds, TypeScript, unit checks and browser checks cover the selected image paths, light/dark rendering, compact navigation, mobile widths and image loading. The full name audits retain existing findings in historical compatibility/evidence files; a comparison against the previous commits found no new legacy-name findings from this change. No remote support-widget configuration, account actions or deployment is performed by asset regeneration.

### Recorded checks (6 December 2026)

- Production builds and TypeScript checks passed for all three projects.
- Web: 995 unit tests passed; 8 browser tests cover public/account/workspace layouts, mobile/desktop widths and saved light/dark themes.
- Admin: 47 unit tests passed (8 existing skips); 2 browser tests verify mobile/desktop branding on light and dark surfaces.
- Backend: 53 company-email tests and 12 report tests passed; all 9 email previews regenerated.
- Actual web/backend PDF header helpers rendered and were visually inspected.
- Every selected master matches the supplied kit SHA-256 and file bytes.
- Existing legacy-name audit findings: web 28, backend 7; no new findings were introduced. These historical audit findings are not reported as passing audits.

### PR merge readiness

The branding PR also restores CI readiness: patch glob/minimatch resolutions and the ExcelJS unzipper dependency while retaining the archiver stream API. Jest 30, compatible ts-jest/types and modern coverage/cache dependencies remove legacy vulnerable glob consumers. Npm and pnpm overrides/locks remain synchronized in policy. No security exception was added or widened.

Receipt and invitation assertions now expect the selected wordmark asset and mint colour. Local validation passed 165 unit suites / 5,171 tests with coverage and 33 integration suites / 226 tests against a disposable loopback-only PostgreSQL database, which was stopped afterwards. A clean npm install, Prisma generation, TypeScript, the unchanged security gate and archive regression checks passed. Hosted CI still gates merging.

The security test command includes buffered and streaming XLSX round trips plus absolute-ignore handling under brace-containing directories. Upstream references: [glob fix](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g), [minimatch fix](https://github.com/advisories/GHSA-3924-r96c-gp9w).

### Brand typography roles

The supplied brand guide assigns **Inter** to body copy, tables and controls, **Inter Tight** to product headings and compact interface labels, and **Fraunces** to editorial/public storytelling headings. Use bundled, SIL OFL licensed fonts; keep logo lettering as supplied vector outlines. Code remains monospace for readability. Email clients that block web fonts use the declared system fallbacks; the generated Supabase HTML must be pasted manually after the public font assets are deployed.

Print exports embed a static Inter derivative with supplemental DejaVu glyphs for existing multilingual coverage (both licenses are retained beside the fonts). The source kit’s `09-source/generate-print-fonts.py` reproduces the regular/bold assets using FontTools; Inter glyphs take precedence. Spreadsheet files request Inter / Inter Tight and use the viewer’s fallback when those fonts are not installed.
