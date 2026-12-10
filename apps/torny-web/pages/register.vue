<script setup lang="ts">
/**
 * torny.co/register — legacy claim-your-club path. Kept alive for old
 * inbound links. Gated by brief 162 (CRM not ready for public clubs)
 * to funnel traffic into /register-interest instead of the live
 * signup wizard. Flip back to /signup when the CRM is production-ready.
 */
const target = '/register-interest?src=register-redirect'
if (import.meta.server) {
  await navigateTo(target, { redirectCode: 302 })
} else {
  await navigateTo(target)
}
</script>

<template>
  <div />
</template>
