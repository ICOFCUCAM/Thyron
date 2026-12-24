# Premium upgrade review, 2026-12-24

The owner asked whether THYRON looks professional and premium: the engine, design, style and colour. The owner also asked for more than 200 features that would make it a top-tier product with no rival. This review is based on screenshots of the live test site taken on 2026-12-24 (in [screenshots/](screenshots/)) and on the code.

## 1. Verdict

**Engine: professional, and stronger than most competitors on governance.**
- Row-level tenant isolation forced in the database.
- Two-person rules, append-only audit with a hash chain, evidence chain of custody and residency enforced per country.
- AI providers with fallback that never breaks residency.
- 2,216 database checks and about 1,900 API tests.

Few products in this market can show that.

**Design: not premium.** It is clean, accessible, truthful and consistent, but it looks like a well-built government form, not a top-tier product. The evidence:

| Area | What the screenshots show | Effect |
|---|---|---|
| Brand | The colour theme is literally `provisional.css`: one navy blue, greys, no secondary palette. The logo is the word THYRON in spaced capitals; there is no mark, no icon and no favicon set. | Nothing is memorable or recognisable |
| Website | The home page is text in boxes. It has no product images, illustrations, diagrams, icons, motion or proof (customers, certifications, numbers). A language-choice splash page stands before the site. The banner "THYRON is in development" sits under the hero. | It reads as a draft or a tender document, not a market leader |
| Apps | The top bars are crowded: a full language drop-down, a "Notifications" text button, the role badge and sign-out all compete with the navigation, and the navigation wraps. Dashboards are numbers in grey boxes and lists of key–value rows; there are no charts, maps or timelines. Status pills are the main visual element. | Usable, but not a command centre |
| Staff console | Raw technical codes (`af-shared-1`, `test-region`) and explanatory paragraphs about missing features are on the overview. | Internal tool feel |
| Mobile | The website works on a phone, but the hero is a wall of text and the menu is a plain button. | Functional only |
| Data visualisation | There are none anywhere: no chart, map, graph, timeline or heat map, in a product whose job is awareness. | The biggest gap against competitors |

**What competitors set as the bar:** intelligence and media platforms such as Palantir, Dataminr, Recorded Future, Meltwater, Brandwatch, Talkwalker and Sprinklr lead with:
- a live map or feed of signals;
- dense but calm dashboards;
- confident brand design;
- product screenshots and video on the website;
- customer proof;
- fast keyboard-driven workflows.

THYRON's governance is stronger than theirs. Its presentation is far behind.

## 2. What can be done

A milestone for brand and experience (proposed as M20), in this order:

1. **Brand system first.** A real identity (logo mark, colour palette with a signature accent, typography, iconography, illustration and photography style, motion), turned into design tokens that replace `provisional.css` in every app and the website. A designer or brand agency should own the identity; engineering builds it into the tokens and components.
2. **Visualisation layer.** One charting and mapping library for the whole product, built on the design tokens and accessible (tables behind every chart).
3. **App shell redesign.** A command-centre layout with a side navigation, compact header, command palette, notification bell with a count, language in the user menu, and a light and dark theme.
4. **Website rebuild on the new brand.** Product imagery, diagrams, motion, proof and conversion paths, keeping the truthfulness rules (no invented customers, figures or certifications).
5. **Feature depth** from the list below, prioritised with the owner.

## 3. More than 200 features for a premium, top-tier THYRON

Marked **[W]** website, **[A]** applications, **[E]** engine, **[B]** brand or business. None of these may break the binding rules: there are no country defaults, no invented claims, and every AI and data action is governed and audited.

### 3.1 Brand identity and design system (1–24)
1. [B] A logo mark (symbol) beside the wordmark, usable at 16 px.
2. [B] A full favicon and app-icon set (browser, iOS, Android, PWA, Windows tiles).
3. [B] A signature brand accent colour with a full palette (primary, secondary, neutrals, data colours) that passes WCAG AA in light and dark.
4. [B] A categorical palette for charts (8–10 colours, colour-blind safe), plus sequential and diverging scales for maps.
5. [B] A licensed display typeface for headings, with a text face tuned for dense data, including Arabic and other scripts in matching weights.
6. [B] Tabular numerals everywhere figures are compared.
7. [B] A custom icon set (about 150 icons) in one stroke style, covering every module, status and action.
8. [B] An illustration style for empty states, onboarding and the website (abstract and geometric, never stock photos of people "hacking").
9. [B] A photography direction: institutions, places and teams, with licensed images only.
10. [B] A motion language: easing, durations, and entrance and state-change animations, all honouring "reduce motion".
11. [B] A brand voice guide: calm, exact and confident, never hype.
12. [B] Design tokens published as one package for web, email, PDF and slides.
13. [A] Replace `provisional.css` with the brand theme in all apps.
14. [A] A light theme, a dark theme and a high-contrast theme, switchable per user and following the system setting.
15. [A] A density setting: comfortable or compact.
16. [A] A component gallery (Storybook or similar) with every component, state and theme, used in design review.
17. [A] Elevation, radius and spacing scales applied consistently: no more boxed-grey-card look.
18. [A] Skeleton loaders instead of spinners.
19. [A] Micro-interactions: hover, press and success states, with subtle transitions.
20. [A] Polished focus rings that stay visible and on brand.
21. [B] A branded PDF template for reports, court exports, invoices and contracts.
22. [B] A branded slide template for sales and briefings.
23. [B] Branded e-mail templates in FlyttMail for every notification kind.
24. [B] A brand portal with downloadable logos and rules for partners and the press.

### 3.2 Public website: structure and content (25–60)
25. [W] Open straight onto the home page in the visitor's browser language, with the language switcher in the header; no language-choice splash page.
26. [W] A hero with a product visual (an animated, truthful rendering of the intelligence workspace) instead of text alone.
27. [W] A short, strong value line under the brand line "Intelligence Before Impact", with one primary call to action.
28. [W] Move the "in development" notice to a discreet, truthful status line rather than a banner under the hero (it stays truthful).
29. [W] Product tour pages, one per module, each with screenshots, a diagram and the governance controls it enforces.
30. [W] An interactive platform diagram: control plane, data planes and sovereign installation, clickable.
31. [W] A "how a decision is made" story: signal → alert → case → approved communication, animated.
32. [W] An editions comparison table with module and capacity rows (no prices).
33. [W] A deployment-model selector: answer three questions, see the right model.
34. [W] A trust centre: security architecture, data residency, sub-processors, certifications as they are earned, a security.txt, responsible disclosure and status.
35. [W] A responsible-use page with case examples of requests THYRON refuses.
36. [W] Sector pages: government, regulators, critical infrastructure, enterprises, agencies.
37. [W] Use-case pages: disinformation response, crisis communications, threat to staff, public-safety awareness, evidence for courts.
38. [W] Country and region pages, generated from configuration and showing only what is truly available.
39. [W] A partner directory of certified partners, from the partner programme data.
40. [W] A procurement hub: tender pack, security questionnaire answers, standard contracts and accessibility statement, each downloadable.
41. [W] A resources library: white papers, briefs and webinars.
42. [W] A news and insights section with articles by THYRON experts.
43. [W] Customer stories, added only when real and approved by the customer.
44. [W] A careers page.
45. [W] A leadership and governance page (board, ethics advisory panel when formed).
46. [W] A glossary of intelligence and governance terms.
47. [W] A frequently asked questions page per audience.
48. [W] A live platform status page (status.thyron…).
49. [W] Developer pages: API overview, OpenAPI reference rendered beautifully, SDKs, change log.
50. [W] A public change log and roadmap with only committed items.
51. [W] Accessible video explainers with captions and transcripts in every language.
52. [W] Downloadable brand-styled one-pagers per edition.
53. [W] Event pages for briefings and demonstrations.
54. [W] An "ask for a demonstration" flow with scheduling, sending into the enquiry inbox.
55. [W] A pilot-request form with use case, country and timeline, routed to commercial administration.
56. [W] A secure contact for sensitive enquiries (encrypted form).
57. [W] A press kit page.
58. [W] Breadcrumbs, related-content blocks and a strong footer site map.
59. [W] Site search across pages and resources.
60. [W] Print styles for every page (procurement officers print).

### 3.3 Website: engineering and conversion (61–80)
61. [W] Core Web Vitals in the green on mobile: LCP under 1.5 s, CLS 0, INP under 100 ms.
62. [W] Responsive images (AVIF/WebP) with art direction for phones.
63. [W] Self-hosted fonts, subset per language.
64. [W] Scroll-linked animations that are light, purposeful and disabled under "reduce motion".
65. [W] Structured data (Organization, Product, FAQ) for search engines.
66. [W] Per-page Open Graph and social cards generated from the brand template.
67. [W] Search engine metadata, sitemaps and hreflang for every language.
68. [W] Privacy-respecting analytics (self-hosted, no cookies) to measure conversion.
69. [W] A/B testing of calls to action without third-party trackers.
70. [W] A content management workflow so marketing can edit pages with review and versions.
71. [W] Professional translation and in-country review for French, Arabic and each new language.
72. [W] More languages as countries are added (Swahili and Luganda for Uganda when reviewed).
73. [W] A WCAG 2.2 AA audit by an external accessibility firm, published.
74. [W] Content security policy with no inline scripts; subresource integrity.
75. [W] An enquiry pipeline into commercial administration (lead records, follow-up tasks).
76. [W] A newsletter with double opt-in, through FlyttMail.
77. [W] A cookie-free and consent-free design, kept and stated.
78. [W] Uptime monitoring and alerting for the website.
79. [W] Edge caching close to every region.
80. [W] 404 and error pages designed on brand, with search.

### 3.4 Application shell and navigation (81–100)
81. [A] A side navigation that collapses, with module icons, replacing the wrapping top bar.
82. [A] A compact top bar: workspace switcher, global search, notification bell with an unread count, and a user menu.
83. [A] Language, theme and density in the user menu instead of large drop-downs in the header.
84. [A] A command palette (Ctrl/⌘-K) for navigation and actions.
85. [A] Keyboard shortcuts for every frequent action, with a cheat sheet.
86. [A] Global search across alerts, cases, content, sources and people, each result checked against permissions.
87. [A] Recently viewed items and favourites.
88. [A] Breadcrumbs and a back stack that remembers filters.
89. [A] Multi-tab friendly: links that open the exact view and filters.
90. [A] Split views: a list on the left and the detail on the right.
91. [A] Resizable, sortable, filterable data grids with saved views, column chooser, export and sticky headers.
92. [A] Inline editing where safe, with optimistic updates and undo.
93. [A] Bulk actions with a preview of what will happen.
94. [A] Rich empty states with an illustration, an explanation and the first action.
95. [A] First-run onboarding per role: a guided checklist.
96. [A] In-app help: contextual tips and a help panel linked to the documentation.
97. [A] A "what's new" panel after each release.
98. [A] Session timeout warnings with a countdown and save.
99. [A] Offline and poor-network states designed (the PWA).
100. [A] Plain-language labels for technical codes (regions, deployment codes), with the code shown on hover.

### 3.5 Dashboards and visualisation (101–125)
101. [A] An executive dashboard per role with charts, not key–value lists.
102. [A] A live situational map: observations and alerts by place, clustered, with time playback (where location is lawful and present).
103. [A] Timelines for incidents and cases, with events, decisions and evidence on one axis.
104. [A] Trend charts for narratives and topics, with anomaly markers.
105. [A] A volume and sentiment heat map by source and day.
106. [A] Network graphs of accounts, narratives and amplification, for analysts only, governed and audited.
107. [A] A publishing calendar with drag-and-drop rescheduling, subject to approval.
108. [A] A funnel for content: draft → review → approved → published → performance.
109. [A] Platform performance charts per connected account.
110. [A] KPI tiles with sparklines and comparison against the previous period.
111. [A] Drill-down from any chart to the records behind it.
112. [A] An accessible data table behind every chart, and text summaries for screen readers.
113. [A] Customisable dashboards: add, move and resize widgets per user and per role template.
114. [A] Wallboard and full-screen mode for operations rooms, auto-refreshing.
115. [A] A briefing mode: a dashboard turned into a printable or PDF brief.
116. [A] Scheduled reports by e-mail through FlyttMail, governed by roles.
117. [A] Annotations on charts ("statement issued here").
118. [A] Comparison of two periods, two regions or two narratives.
119. [A] Threat-level indicators with explanations of why.
120. [A] A service-level dashboard for the customer: uptime, support response and backups.
121. [A] A staff console global map of deployments and their health.
122. [A] A staff console revenue and renewal dashboard with charts (ARR, pipeline, renewals due).
123. [A] Capacity charts: use against licence limits over time.
124. [A] AI usage and cost charts per workspace, provider and task type.
125. [A] An audit activity dashboard: who did what, with outliers flagged.

### 3.6 Intelligence workspace depth (126–150)
126. [E] Real-time streaming of new observations and alerts into open screens (server-sent events or WebSocket).
127. [E] Entity extraction (people, organisations, places) with the personal-data flags respected.
128. [E] Narrative clustering: group observations into stories automatically, explained and reviewable.
129. [E] Language detection and governed machine translation of observations.
130. [E] Near-duplicate and coordinated-behaviour detection across sources.
131. [E] Source credibility scoring over time, with the analyst's override recorded.
132. [E] Watchlists of topics, terms and official accounts (never private individuals without authorisation).
133. [E] Alert rules with a visual builder and a dry run against the last 30 days.
134. [E] Alert deduplication and grouping, with snooze and escalation policies.
135. [E] On-call schedules and escalation through notifications.
136. [E] Case templates per case type, with checklists.
137. [E] Evidence viewer for images, video, documents and web captures, with hash verification shown.
138. [E] Web capture of public pages as forensic snapshots (WARC) with timestamps.
139. [E] Redaction tools for exports, recorded in custody.
140. [E] Court-export bundles with a printable custody report and verification instructions.
141. [E] Analyst notes with mentions, threads and attachments.
142. [E] Task assignment within cases, with due dates.
143. [E] A structured analytic techniques toolkit (hypotheses, key assumptions), stored with the case.
144. [E] AI-assisted summaries with sources cited inline and reviewed before use.
145. [E] An AI "ask the case" assistant over the case's own records only, governed and logged.
146. [E] Saved searches with alerts.
147. [E] Briefing-note generator from selected findings, routed through editorial approval.
148. [E] Imports from licensed feeds and partner feeds through the connector registry.
149. [E] Exports to the customer's own systems (SIEM, case systems) through signed webhooks.
150. [E] A legal-authorisation expiry calendar, with renewal workflow.

### 3.7 Communications and content studio (151–170)
151. [A] A rich text editor with styles, tables, media and footnotes.
152. [A] Live, real-time co-editing with presence.
153. [A] Comments and suggestions on versions, resolved before approval.
154. [A] Side-by-side version comparison with highlighted changes.
155. [A] Platform previews: how a post will look on each network and device.
156. [A] A media library with tags, rights, expiry and alternative text required.
157. [E] Media on content versions (images and video) so Instagram, YouTube and TikTok can publish.
158. [E] Image and video processing: resizing per platform, captions and subtitles.
159. [A] Templates and approved message blocks for recurring communications.
160. [A] A crisis-communications kit: pre-approved holding statements per scenario.
161. [A] Multi-language variants of one message, linked and reviewed together.
162. [A] A readability and tone check against the institution's style guide.
163. [E] Fact and source checks: every claim linked to its source before approval.
164. [A] A campaign planner with objectives, audiences and measured results.
165. [A] Best-time-to-publish suggestions per account, explained.
166. [E] A scheduled token-refresh worker for connected accounts.
167. [A] A social inbox for replies and mentions on official accounts, with assignment.
168. [A] Approval on mobile with a secure, step-up confirmation.
169. [E] Withdrawal and correction across all platforms in one action.
170. [A] Post-publication performance reports per campaign.

### 3.8 AI layer (171–185)
171. [E] Provider order, regions and keys configured in the staff console, not only in deployment settings.
172. [E] Per-customer choice of permitted AI providers within the country's rules.
173. [E] Prompt and agent library with versioning and evaluation results.
174. [E] An evaluation harness: quality, bias and safety tests per agent before release.
175. [E] Retrieval over the customer's own approved documents (policies, style guides), isolated per tenant.
176. [E] Citations and confidence on every AI output.
177. [E] Cost budgets and alerts per workspace.
178. [E] Streaming AI responses in the studio for a fast feel.
179. [E] Human feedback on AI outputs, feeding evaluations.
180. [E] AI transparency page per customer: which provider served what, from `ai.provider_calls`.
181. [E] An in-country or self-hosted model option per country, already possible as `self_hosted`, packaged for sovereign installations.
182. [E] Speech-to-text for public video and audio sources, governed.
183. [E] Image understanding (text in images, logos) for observations, governed.
184. [E] Automatic AI disclosure labels on published content where required.
185. [E] Kill switches surfaced to customers with clear status, already built, given a polished design.

### 3.9 Collaboration, mobile and integrations (186–200)
186. [A] A native-feeling mobile app (installable PWA first, native later) for alerts, approvals and briefings.
187. [A] Push notifications for critical alerts, with quiet hours.
188. [A] A secure team chat per incident and case, recorded and exportable.
189. [A] Video-call links and minutes attached to incidents.
190. [A] Calendar integration for publications and authorisation expiries.
191. [E] Single sign-on with the customer's identity provider (SAML and OIDC) and SCIM user provisioning.
192. [E] Integrations with Microsoft 365 and Google Workspace for documents and calendars.
193. [E] A public, versioned REST API with SDKs (TypeScript, Python) and API keys per workspace.
194. [E] Outbound webhooks for customers' systems, signed.
195. [E] Zapier-style no-code automation inside the governance rules.
196. [E] Import and export in open formats (CSV, JSON, STIX for threat indicators).
197. [A] Shareable read-only briefing links with expiry and watermark.
198. [A] Watermarking of exported documents with the user and time.
199. [A] Guest access for external counsel on a single case, time-boxed and audited.
200. [E] A partner portal for certified partners: deployments, certifications and support.

### 3.10 Trust, security and compliance experience (201–215)
201. [A] A customer security centre: sign-ins, devices, sessions, API keys and staff access grants.
202. [E] Passkeys (WebAuthn) as the default second factor.
203. [E] Risk-based sign-in: new device, impossible travel, with step-up.
204. [E] Customer-managed encryption keys per tenant (bring your own key).
205. [E] Data residency shown per record ("stored in …").
206. [E] Automatic evidence of controls for ISO 27001 and SOC 2 audits.
207. [B] ISO/IEC 27001 certification, then SOC 2 Type II, then national schemes (each named only once earned).
208. [B] An independent penetration test each year (Opalava first) with a public summary.
209. [B] A bug bounty programme.
210. [A] Compliance reports one click away: data-subject requests, retention and holds.
211. [A] Explainability panels: why an alert fired, why a request was refused.
212. [E] Tamper-evident audit log verifiable by the customer with a published tool.
213. [E] Transparency reports: government requests, refusals.
214. [E] Ethics review workflow for sensitive use cases before activation.
215. [A] Plain-language policy summaries beside legal text.

### 3.11 Performance, reliability and operations (216–230)
216. [E] Sub-second page loads in the apps: code splitting, caching and prefetching.
217. [E] Real-user monitoring of the apps' speed, by country.
218. [E] Read replicas and caching for dashboards at national scale.
219. [E] A search engine (OpenSearch or PostgreSQL full text) for observations at scale.
220. [E] A message broker for high-volume events, as the relay already allows.
221. [E] Multi-region active–active for the control plane.
222. [E] Zero-downtime deployments with canaries and automatic rollback.
223. [E] Published service levels per edition and measured against them.
224. [E] Chaos testing of failover, scheduled.
225. [E] Backups verified by automatic restore tests, reported as metrics.
226. [E] Load tests at national scale before each country launch.
227. [E] Synthetic monitoring of every critical user journey.
228. [E] A customer-facing status page with incident history.
229. [E] 24×7 support tooling: tickets, priority and SLA timers inside the staff console.
230. [E] Release notes generated from changes, in every language.

### 3.12 Commercial, onboarding and customer success (231–245)
231. [B] A guided pilot programme: success criteria tracked in the product.
232. [A] A customer onboarding wizard: organisation, people, accounts, sources and first rule.
233. [A] Sample data and a sandbox workspace for training.
234. [B] A training academy with courses and certification for customer staff.
235. [B] A certified-partner training track.
236. [A] In-product health score for each customer (adoption, usage, issues) for THYRON staff.
237. [A] Renewal and expansion insights in the staff console.
238. [B] A customer advisory board.
239. [A] Quarterly business review reports generated from the data.
240. [B] Localised contracts and invoices per country.
241. [A] A self-service billing view for customers: invoices and payments (no catalogue prices).
242. [B] Reference architecture documents per deployment model.
243. [B] A procurement-ready security and privacy documentation pack.
244. [B] Analyst relations (Gartner, Forrester, IDC) once there are customers.
245. [B] Awards and certifications, shown only when earned.

## 4. Suggested order

1. **Brand identity** (1–12, by a designer), then the **design system** in code (13–24).
2. **App shell** (81–100) and **visualisation** (101–125): the biggest visible change for customers.
3. **Website rebuild** (25–80) on the new brand.
4. **Engine depth** by owner priority: intelligence (126–150), content and media (151–170), AI (171–185).
5. **Trust and scale** (201–230) alongside the first country launch.
6. **Commercial and success** (231–245) with the pilot.

Each step keeps THYRON's rules: no country defaults, no invented claims, governance and audit on every action.
