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
    public: {
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL ?? 'http://localhost:3002',
      // Brief 162 gate — flip to 'true' locally to reach the signup
      // wizard while the CRM isn't ready for public clubs yet.
      signupEnabled: (process.env.NUXT_PUBLIC_SIGNUP_ENABLED ?? '') === 'true',
      // Brief 162 FE — POST target for the register-interest form.
      // TornyLeadsStack has its own API Gateway so this hostname will
      // shift when it moves behind a vanity domain; env-var it rather
      // than hardcoding.
      platformLeadsUrl:
        process.env.NUXT_PUBLIC_PLATFORM_LEADS_URL
        ?? 'https://5sfsdtjhn2.execute-api.ap-southeast-2.amazonaws.com/Prod/public/leads',
    },
  },

  nitro: {
    preset: 'cloudflare-pages',
    prerender: {
      crawlLinks: false,
    },
  },

  routeRules: process.env.NODE_ENV === 'production'
    ? {
        '/': { swr: 300 },
        '/sign-in': { swr: 300 },
        '/api/**': { cache: false },
      }
    : {
        '/api/**': { cache: false },
      },

  app: {
    head: {
      htmlAttrs: { lang: 'en' },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ],
    },
  },

  typescript: {
    strict: true,
  },
})
