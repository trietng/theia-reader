---
name: Folio
colors:
  surface: '#f8f9fd'
  surface-dim: '#d8dade'
  surface-bright: '#f8f9fd'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f2f3f7'
  surface-container: '#eceef2'
  surface-container-high: '#e7e8ec'
  surface-container-highest: '#e1e2e6'
  on-surface: '#191c1f'
  on-surface-variant: '#53433e'
  inverse-surface: '#2e3134'
  inverse-on-surface: '#eff1f5'
  outline: '#86736d'
  outline-variant: '#d9c2ba'
  surface-tint: '#8f4c34'
  primary: '#6f331d'
  on-primary: '#ffffff'
  primary-container: '#8c4a32'
  on-primary-container: '#ffc9b7'
  inverse-primary: '#ffb59c'
  secondary: '#4e6358'
  on-secondary: '#ffffff'
  secondary-container: '#d1e8da'
  on-secondary-container: '#54695e'
  tertiary: '#5a4000'
  on-tertiary: '#ffffff'
  tertiary-container: '#785600'
  on-tertiary-container: '#fdce73'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#ffdbcf'
  primary-fixed-dim: '#ffb59c'
  on-primary-fixed: '#380c00'
  on-primary-fixed-variant: '#72351f'
  secondary-fixed: '#d1e8da'
  secondary-fixed-dim: '#b5ccbf'
  on-secondary-fixed: '#0b1f17'
  on-secondary-fixed-variant: '#374b41'
  tertiary-fixed: '#ffdea4'
  tertiary-fixed-dim: '#eec067'
  on-tertiary-fixed: '#261900'
  on-tertiary-fixed-variant: '#5d4200'
  background: '#f8f9fd'
  on-background: '#191c1f'
  surface-variant: '#e1e2e6'
typography:
  display:
    fontFamily: Literata
    fontSize: 44px
    fontWeight: '600'
    lineHeight: 52px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Literata
    fontSize: 32px
    fontWeight: '600'
    lineHeight: 40px
    letterSpacing: -0.015em
  headline-md:
    fontFamily: Literata
    fontSize: 24px
    fontWeight: '500'
    lineHeight: 32px
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Literata
    fontSize: 20px
    fontWeight: '500'
    lineHeight: 28px
  book-title:
    fontFamily: Literata
    fontSize: 18px
    fontWeight: '600'
    lineHeight: 24px
  body-reading-lg:
    fontFamily: Literata
    fontSize: 20px
    fontWeight: '400'
    lineHeight: 34px
    letterSpacing: 0.005em
  body-reading:
    fontFamily: Literata
    fontSize: 17px
    fontWeight: '400'
    lineHeight: 29px
    letterSpacing: 0.005em
  body-reading-sm:
    fontFamily: Literata
    fontSize: 15px
    fontWeight: '400'
    lineHeight: 24px
  ui-body:
    fontFamily: Hanken Grotesk
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  ui-body-medium:
    fontFamily: Hanken Grotesk
    fontSize: 14px
    fontWeight: '500'
    lineHeight: 20px
  ui-label-lg:
    fontFamily: Hanken Grotesk
    fontSize: 13px
    fontWeight: '600'
    lineHeight: 18px
    letterSpacing: 0.02em
  ui-label:
    fontFamily: Hanken Grotesk
    fontSize: 12px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: 0.02em
  ui-label-xs:
    fontFamily: Hanken Grotesk
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 14px
    letterSpacing: 0.04em
  ui-meta-mono:
    fontFamily: Hanken Grotesk
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 16px
    letterSpacing: 0.01em
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  gutter: 1.5rem
  gutter-spread: 3rem
  margin: 2rem
  margin-zen: 4rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 1rem
  space-lg: 1.5rem
  space-xl: 2.5rem
  space-2xl: 4rem
---

## Brand & Style

This design system is tailored for an immersive, distraction-free desktop EPUB and long-form reading environment. The brand personality balances classical bookmaking craftsmanship with the quiet precision of high-end desktop software. It evokes the tactile tranquility of a private library: calm, intellectual, dignified, and unobtrusive.

The design movement combines **Minimalist Editorial** with **Tactile Subtlety**:
- **Choreographed Invisibility:** Chrome and utility controls retreat when reading begins, allowing typography and the page canvas to take absolute focus.
- **Warm Bookmaking Ergonomics:** Stark white-and-black contrast is avoided in favor of warm, calibrated paper substrates that prevent ocular fatigue over multi-hour reading sessions.
- **Physical Literary Cues:** Margin ratios, running headers, footnote popovers, and bookmarks borrow structural principles from fine book typography rather than generic web application layouts.

## Colors

The palette is anchored in archival paper stocks, natural mineral inks, and subdued organic highlights.

### Primary, Secondary & Accent Colors
- **Primary (`#8C4A32` - Terracotta):** Used selectively for active bookmarks, key callouts, and primary focal interactions. It carries the richness of dried red clay or traditional bookbinders' cloth.
- **Secondary (`#5B7065` - Sage Slate):** Applied to reading progress indicators, secondary badges, search filters, and subdued annotation tags.
- **Tertiary (`#C49A45` - Muted Ochre):** Reserved for persistent text highlights, marginalia pins, and star ratings.

### Neutral & Reading Substrates
- **Text & Foreground (`#24272A` - Deep Charcoal Slate):** Replaces pure `#000000` to eliminate optical vibration against light grounds while maintaining WCAG AAA legibility.
- **Paper Canvas (`#F9F6F0` - Warm Parchment):** The default light canvas tone, calibrated to simulate archival acid-free paper.
- **Panel Surface (`#F0ECE1` - Pressed Linen):** Used for sidebars, floating toolbars, and inspector drawers to distinguish chrome from the reader spread.
- **Divider & Ghost Border (`#E2DDD2`):** Ultra-soft structural hairline boundaries.

### Theme Modes (User Reading Modes)
- **Day (Parchment):** Surface `#F9F6F0`, Chrome `#F0ECE1`, Text `#24272A`.
- **Sepia (Library):** Surface `#F2E8D5`, Chrome `#E7DCBF`, Text `#382E2B`.
- **Night (Obsidian Velvet):** Surface `#1A1C1E`, Chrome `#141517`, Text `#DCD7CE`, Primary Accent `#D47A5B`, Secondary Accent `#7E998B`.

## Typography

Typography is the foundational core of this desktop reading system. We pair **Literata**—a humanist, highly legible contemporary serif designed specifically for digital reading—with **Hanken Grotesk**, a clean, crisp, neutral sans-serif that anchors UI controls, sidebars, and navigational indices.

### Reading Hierarchy Rules
- **Line Length (Measure):** The central reading column must strictly default between 60 to 75 characters per line (optimal optical measure: 580px to 680px for single-page; up to 1100px for two-page spread).
- **Proportional Leading:** Body reading sizes maintain a generous `lineHeight` ratio of ~1.65x to 1.7x to prevent line re-reading and fatigue.
- **Numeral Figures:** Reading body text prefers proportional old-style figures where available; all UI metadata, chapter counters, page numbers, and time estimates use lining tabular figures from Hanken Grotesk.
- **Editorial Details:** Chapter headers feature subtle letterspacing with generous upper padding (minimum `space-xl` equivalent). Drop caps, when enabled, align to precisely three lines of body text.

## Layout & Spacing

The layout is engineered around an adaptive desktop workspace featuring three structural regions: Collapsible Navigation Drawer (Library/TOC), Primary Reading Canvas, and Contextual Inspector (Annotations/Settings).

### Layout Modes
1. **Zen Reading Mode:** The navigation rail and inspector collapse entirely into hidden edge triggers. The page canvas centers horizontally with `margin-zen` (64px) safe margins.
2. **Two-Page Book Spread:** Activated on desktop displays >= 1440px wide. Two symmetrical columns separated by `gutter-spread` (48px) replicate physical open-book visual mechanics.
3. **Studio/Research Mode:** Collapsible 280px left sidebar (TOC / Bookmarks) + centered 720px book page + 320px right sidebar (Notes & Dictionary lookup).

### Desktop Breakpoints
- **Compact Desktop (< 1024px):** Single reading column only; drawers overlay rather than push content.
- **Standard Desktop (1024px - 1439px):** Persistent navigation sidebar optionally pinned; single wide-margin reading canvas.
- **Wide Desktop (>= 1440px):** Automatic support for dual-page book spread with center binding gutter.

## Elevation & Depth

Rather than relying on heavy drop shadows or glassy blurs that distract from printed text, this design system establishes depth through **tonal paper layering** and **whisper-light ambient halation**.

### Elevation Scale
- **Base (Level 0 - Reading Canvas):** Flat, un-elevated warm ground (`#F9F6F0`).
- **Recessed (Level 00 - Canvas Well):** Slighly deeper tone used behind two-page book spreads to simulate a reader's wooden desk surface (`#EDE8DD`).
- **Sidebar & Panels (Level 1):** Delimited primarily by a 1px ghost border (`#E2DDD2`) accompanied by a faint tinted wash: `0 0 1px rgba(36, 39, 42, 0.04), 0 4px 12px rgba(36, 39, 42, 0.03)`.
- **Floating HUD & Reading Toolbars (Level 2):** Floating pill controls (page scrubber, text settings popover) leverage tactile elevation: `0 2px 4px rgba(36, 39, 42, 0.04), 0 8px 24px rgba(36, 39, 42, 0.08)`, encircled by a 1px border (`rgba(226, 221, 210, 0.8)`).
- **Modal Dialogs & Contextual Popovers (Level 3):** High priority overlays (Book metadata, preferences) cast a warm charcoal ambient shadow: `0 8px 16px rgba(36, 39, 42, 0.06), 0 20px 48px rgba(36, 39, 42, 0.12)`.

## Shapes

The design system relies on a **Soft (Level 1)** corner philosophy. The aesthetic reflects trimmed book blocks, library index cards, and classical leather-bound stationery.

- **Standard UI Elements (`0.25rem` / 4px):** Checkboxes, table rows, input fields, and inline action items.
- **Floating Controls & Cards (`0.5rem` / 8px):** EPUB cover thumbnails, settings panels, popover cards, and sidebar containers.
- **Reading Controls & Status Pills (`1.5rem` / 24px - 9999px):** Floating chapter scrubbers, zoom badges, active selection pills, and reading progress indicators adopt a full pill radius to appear tactile and floating over the flat page.
- **Page Edges:** In two-page spread view, the outer corners feature a subtle `4px` radius while the center spine retains an exact `0px` straight seam.

## Components

### Buttons
- **Primary:** Background in Terracotta (`#8C4A32`), text in `#FFFFFF`, corner radius `4px`. Hover deepens to `#763D28`. Focused with a 2px offset ring in Terracotta.
- **Secondary / Ghost:** Transparent background with `#24272A` text; subtle hover fill in Pressed Linen (`#F0ECE1`). Used extensively for window chrome, page jumps, and TOC headers.
- **Pill Toolbar Icon Buttons:** 36x36px circular or soft-pill buttons in floating HUDs; transparent with subtle hover state and tooltip delays of 500ms to avoid distraction.

### Chips & Badges
- **Annotation Tags:** 22px height, 4px radius, padded `4px 8px`. Types:
  - *Quote/Highlight:* Tertiary tint (`#C49A45` at 15% opacity, text `#785B18`).
  - *Bookmark:* Primary tint (`#8C4A32` at 12% opacity, text `#8C4A32`).
  - *Vocabulary Note:* Secondary tint (`#5B7065` at 15% opacity, text `#3F5048`).

### Lists & Navigation Trees (Table of Contents)
- Clean, left-aligned indented rows without divider lines.
- Left-hand nested indicator uses a fine 1.5px vertical line in `#E2DDD2`.
- Active chapter marked by a solid 2px left border accent in Terracotta (`#8C4A32`) and medium font weight in Hanken Grotesk; no intrusive full-row background fills.

### Checkboxes & Radio Buttons
- 16x16px boxes with `3px` corner radius for checkboxes, full circle for radios.
- Inactive state: 1.5px border in `#D4CEBF` on `#F9F6F0`.
- Active state: Filled with Sage Slate (`#5B7065`) displaying a crisp white micro-check.

### Input Fields (Search, Marginalia & Notes)
- Background in `#F4F0E6`, bordered by a subtle 1px `#DDD7C8`.
- Focus state switches background to `#FFFFFF` with a crisp 1px border in Terracotta (`#8C4A32`) and no loud glow.
- Typography set in `ui-body` (Hanken Grotesk 14px), placeholder text muted to `#858076`.

### Cards (Library Shelf & Book Details)
- Book thumbnail cards feature a standard 1:1.48 book ratio with an inner 1px translucent inner shadow simulating cover thickness.
- Hover produces a smooth 3px upward translation with soft diffused shadow, revealing subtle reading percentage and last-read timestamp.

### Specialized Reader Components
- **Reading Progress Scrubber:** A minimal 3px hairline track across the bottom bezel, expanding to 6px on hover. Current chapter markers represented by 2px vertical ticks.
- **Selection Action Menu:** Floating horizontal pill directly above highlighted text offering instant actions: *Highlight (Yellow/Terracotta/Sage)*, *Add Note*, *Define (Dictionary)*, *Copy Quote*.
- **Footnote / Marginalia Popover:** Contextual popover anchored directly beneath superscript reference numbers, styled with pressed linen background, 8px radius, and Literata 14px text with full citations.