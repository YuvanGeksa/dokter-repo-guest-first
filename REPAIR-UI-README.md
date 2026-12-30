# Dokter Repo — UI restoration package

## Root cause

The production commit `348a381484fec04c939034c29c0577cae87bb865` replaced `app/globals.css` with only the new Agent aura rules. That removed the existing global Tailwind import and the rest of the shared design-system CSS (sidebar, glass surfaces, typography, forms, cards, and other page styles). The Next.js build could still finish successfully because this is a valid, very small stylesheet; the result was a site rendered without its expected UI styling.

## What this package does

- Restores the complete 115-line `app/globals.css` from the supplied working backup.
- Preserves and appends the Agent ambient aura styles so the new Agent workspace keeps its visual effect.
- Includes the current Agent workspace page, provider/model controls, repository activity endpoint/component, and manual provider model resolution from the deployed source snapshot.
- Keeps the existing GitHub approval workflow and existing security boundaries.

## Apply

Extract the contents of this archive into the root of the project, allowing files to be replaced. Then run:

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

Deploy the corrected source through the connected GitHub repository/Vercel project. The ZIP intentionally excludes `.env`, `.git`, `node_modules`, `.next`, and Vercel build artifacts. Keep your existing Vercel and Supabase environment variables configured in the hosting dashboard.

## Validation note

This package was assembled from the uploaded full project archive plus the current deployed commit's Agent/provider files, with the missing global CSS restored from the uploaded backup. The build logs for deployed commit `348a381` previously showed `Compiled successfully` and completed a production build; however, the CSS regression remained because the global stylesheet had been overwritten. A fresh `npm ci`, lint, typecheck, test suite, and production build were not run in this offline assembly environment.
