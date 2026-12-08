<script setup lang="ts">
// Global modifier stylesheet for section headings — any block that
// surfaces `data-sh="sm|md|lg"` on its heading picks these up without
// needing per-block CSS.
import './styles/section-heading-size.css'
import type { Block } from './types'
import HeroBlock from './blocks/HeroBlock.vue'
import RichTextBlock from './blocks/RichTextBlock.vue'
import EventListBlock from './blocks/EventListBlock.vue'
import EventsCalendarBlock from './blocks/EventsCalendarBlock.vue'
import HonourBoardBlock from './blocks/HonourBoardBlock.vue'
import HonourBoardSearchBlock from './blocks/HonourBoardSearchBlock.vue'
import TournamentSearchBlock from './blocks/TournamentSearchBlock.vue'
import UpcomingTournamentsListBlock from './blocks/UpcomingTournamentsListBlock.vue'
import UpcomingTournamentHeroBlock from './blocks/UpcomingTournamentHeroBlock.vue'
import MembersSearchBlock from './blocks/MembersSearchBlock.vue'
import MembershipJoinFormBlock from './blocks/MembershipJoinFormBlock.vue'
import PeopleGridBlock from './blocks/PeopleGridBlock.vue'
import VenueHireHeroBlock from './blocks/VenueHireHeroBlock.vue'
import VenueSpacesBlock from './blocks/VenueSpacesBlock.vue'
import VenuePackagesBlock from './blocks/VenuePackagesBlock.vue'
import VenueBookingBlock from './blocks/VenueBookingBlock.vue'
import GalleryBlock from './blocks/GalleryBlock.vue'
import BistroMenuBlock from './blocks/BistroMenuBlock.vue'
import SponsorsBlock from './blocks/SponsorsBlock.vue'
import ContactFormBlock from './blocks/ContactFormBlock.vue'
import MembershipCtaBlock from './blocks/MembershipCtaBlock.vue'
import CtaBannerBlock from './blocks/CtaBannerBlock.vue'
import MediaSplitBlock from './blocks/MediaSplitBlock.vue'
import SectionTitleBlock from './blocks/SectionTitleBlock.vue'
import PullQuoteBlock from './blocks/PullQuoteBlock.vue'
import FeatureGridBlock from './blocks/FeatureGridBlock.vue'
import FaqAccordionBlock from './blocks/FaqAccordionBlock.vue'
import FullBleedImageBlock from './blocks/FullBleedImageBlock.vue'
import FullBleedMediaBlock from './blocks/FullBleedMediaBlock.vue'
import TimelineBlock from './blocks/TimelineBlock.vue'
import TwoColumnBlock from './blocks/TwoColumnBlock.vue'
import DividerBlock from './blocks/DividerBlock.vue'
import CustomAiBlock from './blocks/CustomAiBlock.vue'
import ReviewsBlock from './blocks/ReviewsBlock.vue'
import ClubPillarsBlock from './blocks/ClubPillarsBlock.vue'
import OpeningHoursBlock from './blocks/OpeningHoursBlock.vue'

defineProps<{ block: Block }>()
</script>

<template>
  <HeroBlock v-if="block.type === 'hero'" v-bind="block.props" />
  <RichTextBlock v-else-if="block.type === 'richText'" v-bind="block.props" />
  <EventListBlock v-else-if="block.type === 'eventList'" v-bind="block.props" />
  <EventsCalendarBlock v-else-if="block.type === 'eventsCalendar'" v-bind="block.props" />
  <HonourBoardBlock v-else-if="block.type === 'honourBoard'" v-bind="block.props" />
  <HonourBoardSearchBlock v-else-if="block.type === 'honourBoardSearch'" v-bind="block.props" />
  <TournamentSearchBlock v-else-if="block.type === 'tournamentSearch'" v-bind="block.props" />
  <UpcomingTournamentsListBlock v-else-if="block.type === 'upcomingTournamentsList'" v-bind="block.props" />
  <UpcomingTournamentHeroBlock v-else-if="block.type === 'upcomingTournamentHero'" v-bind="block.props" />
  <MembersSearchBlock v-else-if="block.type === 'membersSearch'" v-bind="block.props" />
  <MembershipJoinFormBlock v-else-if="block.type === 'membershipJoinForm'" v-bind="block.props" />
  <PeopleGridBlock v-else-if="block.type === 'peopleGrid'" v-bind="block.props" />
  <VenueHireHeroBlock v-else-if="block.type === 'venueHireHero'" v-bind="block.props" />
  <VenueSpacesBlock v-else-if="block.type === 'venueSpaces'" v-bind="block.props" />
  <VenuePackagesBlock v-else-if="block.type === 'venuePackages'" v-bind="block.props" />
  <VenueBookingBlock v-else-if="block.type === 'venueBooking'" v-bind="block.props" />
  <GalleryBlock v-else-if="block.type === 'gallery'" v-bind="block.props" />
  <BistroMenuBlock v-else-if="block.type === 'bistroMenu'" v-bind="block.props" />
  <SponsorsBlock v-else-if="block.type === 'sponsors'" v-bind="block.props" />
  <ContactFormBlock v-else-if="block.type === 'contactForm'" v-bind="block.props" />
  <MembershipCtaBlock v-else-if="block.type === 'membershipCta'" v-bind="block.props" />
  <CtaBannerBlock v-else-if="block.type === 'ctaBanner'" v-bind="block.props" />
  <MediaSplitBlock v-else-if="block.type === 'mediaSplit'" v-bind="block.props" />
  <SectionTitleBlock v-else-if="block.type === 'sectionTitle'" v-bind="block.props" />
  <PullQuoteBlock v-else-if="block.type === 'pullQuote'" v-bind="block.props" />
  <FeatureGridBlock v-else-if="block.type === 'featureGrid'" v-bind="block.props" />
  <FaqAccordionBlock v-else-if="block.type === 'faqAccordion'" v-bind="block.props" />
  <FullBleedImageBlock v-else-if="block.type === 'fullBleedImage'" v-bind="block.props" />
  <FullBleedMediaBlock v-else-if="block.type === 'fullBleedMedia'" v-bind="block.props" />
  <TimelineBlock v-else-if="block.type === 'timeline'" v-bind="block.props" />
  <TwoColumnBlock v-else-if="block.type === 'twoColumn'" v-bind="block.props" />
  <DividerBlock v-else-if="block.type === 'divider'" v-bind="block.props" />
  <CustomAiBlock v-else-if="block.type === 'customAi'" v-bind="block.props" :block-id="block.id" />
  <ReviewsBlock v-else-if="block.type === 'reviews'" v-bind="block.props" />
  <ClubPillarsBlock v-else-if="block.type === 'clubPillars'" v-bind="block.props" />
  <OpeningHoursBlock v-else-if="block.type === 'openingHours'" v-bind="block.props" />
</template>
