<script setup lang="ts">
const route = useRoute()
const club = useClub()
const { data: site } = await useSite()

const slug = computed(() => {
  const raw = route.params.slug
  return Array.isArray(raw) ? raw[0] : raw
})

const event = computed(() =>
  site.value?.events_upcoming?.find((e) => e.slug === slug.value) ?? null,
)

const clubName = computed(() => site.value?.club?.name ?? club.value?.name ?? 'Torny')
// Layout's `titleTemplate` appends " — {clubName}" to every <title>, so
// keep the page's title chunk club-name-free. OG/Twitter titles are
// standalone, so they still name the club.
const title = computed(() => event.value ? event.value.title : 'Event')
const ogTitleText = computed(() =>
  event.value ? `${event.value.title} — ${clubName.value}` : `Event — ${clubName.value}`,
)
const description = computed(() =>
  event.value?.excerpt
    ?? `An event at ${clubName.value}. See the details and RSVP.`,
)
const image = computed(
  () => event.value?.cover_url ?? site.value?.club?.logo_url ?? undefined,
)

useSeoMeta({
  title,
  description,
  ogTitle: ogTitleText,
  ogDescription: description,
  ogImage: image,
  twitterCard: 'summary_large_image',
  twitterTitle: ogTitleText,
  twitterDescription: description,
  twitterImage: image,
})
</script>

<template>
  <article>
    <h1 class="page__heading">Event: {{ route.params.slug }}</h1>
    <p class="page__stub">Event detail fetches from /events/{{ route.params.slug }}.</p>
  </article>
</template>

<style scoped>
.page__heading { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 12px; }
.page__stub { font-family: var(--font-body); color: var(--color-fog); }
</style>
