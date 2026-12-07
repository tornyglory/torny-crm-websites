export default defineNuxtConfig({
  compatibilityDate: '2024-10-01',
  devtools: { enabled: true },

  css: [
    '@torny/design-tokens/fonts.css',
    '@torny/design-tokens/tokens.css',
    '~/assets/styles/base.css',
  ],

  runtimeConfig: {
    tornyApiBaseUrl: process.env.NUXT_TORNY_API_BASE_URL ?? 'http://localhost:3000',
    // Brief 105 / 106 endpoints (variant + custom-facets) live on the
    // Venue API stack, not the SAM CRM base. Fallback is the prod
    // deploy; override locally via NUXT_TORNY_VENUE_BASE_URL if you
    // need to point at a staging stack.
    tornyVenueBaseUrl: process.env.NUXT_TORNY_VENUE_BASE_URL
      ?? 'https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod',
    revalidateSecret: process.env.NUXT_REVALIDATE_SECRET ?? 'dev-secret-change-me',
    public: {
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL ?? 'http://localhost:3001',
      portalUrl: process.env.NUXT_PUBLIC_PORTAL_URL ?? 'http://localhost:3002',
      // Public API base for browser-side calls (/me, /public/*). MUST live on
      // the same registrable domain as the site (`.torny.co`) so the HttpOnly
      // session cookie set by the portal flows on cross-subdomain calls with
      // `credentials: 'include'`. e.g. `https://api.torny.co`.
      apiBaseUrl: process.env.NUXT_PUBLIC_API_BASE_URL ?? '',
    },
  },

  nitro: {
    preset: 'cloudflare-pages',
    prerender: {
      crawlLinks: false,
    },
  },

  // SWR response caching disabled — Nitro's SWR keys responses by pathname
  // only, which cross-contaminates tenants (melbourne.torny.co and
  // nae-nae.torny.co would share a `/` cache entry). Re-enable once we move
  // to a host-aware cache key via defineCachedEventHandler on the renderer.
  routeRules: {
    '/api/**': { cache: false },
  },

  app: {
    // Short cross-fade between SPA routes. mode: 'out-in' means the old
    // page fully leaves before the new one enters — safer than overlap
    // (which can cause layout jump and flicker during the crossover).
    // CSS for .page-enter-active / .page-leave-active lives in base.css.
    pageTransition: { name: 'page', mode: 'out-in' },
    head: {
      htmlAttrs: { lang: 'en' },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ],
      link: [
        // Preconnect to Google Fonts so the TLS handshake is done by the
        // time the font CSS + font files are requested. Gstatic needs
        // crossorigin because font files are fetched via CORS.
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        // Preload the baseline font stylesheet so it starts fetching
        // with the HTML, not after the main CSS bundle parses the
        // @import inside fonts.css. Trim the "thin → bold" FOUT further
        // than display=optional alone — especially on first page view
        // where cache is cold.
        {
          rel: 'preload',
          as: 'style',
          href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&family=JetBrains+Mono:wght@400;500&display=optional',
        },
      ],
    },
  },

  typescript: {
    strict: true,
  },

  vite: {
    build: {
      // Disable per-route CSS code splitting. Vite's default splits
      // each page/component's scoped CSS into its own chunk, which is
      // lazy-loaded on nav. The gap between the new route's component
      // mounting and its CSS chunk arriving is a visible FOUC — text
      // paints with previous-route styles, then re-renders with the
      // right font-weight / size when the chunk lands. That was the
      // "thin → bold flash on every page load" bug.
      //
      // One bundled CSS file loads once with the app shell and applies
      // to every route. Larger first paint, zero nav-time style loading.
      // For a site this size the tradeoff is clearly worth it.
      cssCodeSplit: false,
    },
  },
})
