// Bump this on every deploy. Uses semver (MAJOR.MINOR.PATCH).
// - PATCH: small fixes, tweaks, copy changes
// - MINOR: new features (e.g. R2 deliverables, new sections)
// - MAJOR: breaking changes or a visible overhaul
//
// Keep it in step with package.json — the two had drifted (2.0.0 here against
// 2.1.0 there), so the number shown in Settings was not the number shipped.
//
// 3.0.0 — the mobile and assistant overhaul. Bottom tab bar and a reflowing
// record layout, light mode removed, Tui unified into one thread across
// Telegram and every dashboard surface with visible tool receipts and real
// notification state, event-driven triggers in place of seven daily crons, the
// job record split into tabs, a Money page, and Finance rebuilt around one
// chart. Enough visibly changed that a returning user has to relearn the app.
//
// 3.0.1 — Subscriptions card on the dashboard, under Money.
// 3.0.2 — Xero's $28.18 added to the subscriptions total.
// 3.1.0 — Retainers can be paused (Bainbridge from August), and approved
// videos can be emailed straight to a client's marketing contact.
// 3.2.0 — iPhone work calendar synced into the CRM; Industry and the time
// tracker's Category now use the custom dropdown.
// 3.3.0 — CRM events are written into the iPhone work calendar over CalDAV, so
// the phone needs only one calendar.
// 3.3.1 — iCloud writes made one at a time with retries; parallel PUTs got 500s.
// 3.4.0 — Tui can search the web when asked, mainly to look up clients.
// 3.4.1 — web searches animate while they run (a sweeping magnifier and a
// shimmering label), start the moment the search does, and show the query and
// result count when done.
// 3.5.0 — unanswered client revision requests appear in Your week on the
// dashboard, linking straight to the revision to accept, decline or reply.
// 3.5.1 — those rows name the client, job and deliverable; the retainer row
// names who is owed; Tui's links land under the last bubble of a turn.
// 3.6.0 — client emails are read from the inbox, matched to the client by
// sender, and summarised into a tailored line in Your week ("Marty's Meat
// Smash wants to move Thursday's shoot"), clearing once you reply.
// 3.6.1 — phone pass: no more sideways scrolling (a hidden panel was parked
// off the right edge), tighter mobile spacing, and Add to Home Screen opens
// full screen with the favicon's bird as the app icon.
// 3.7.0 — the phone tab bar is a floating liquid-glass capsule (Today, Jobs,
// Retainers, Settings) with a sliding highlight, and Tui AI is its own round
// glass button beside it.
// 3.7.1 — the tab bar's highlight can be pressed and dragged like iOS 26
// glass, and focusing a field (the Tui message box) no longer zooms the page.
// 3.8.0 — Tui: a dropped connection no longer wipes the reply or says "try
// again" after work saved (it keeps the receipts and says what went through),
// the server finishes a turn even if the phone disconnects, and creating a
// client twice is guarded. Booking a new client's job is one call with the
// status, notes and agreed price read from the email thread, template tasks
// insert in one batch, and the dashboard chat runs on Claude Haiku 5.5.
// 3.9.0 — the dashboard's money graph moves under Tui and stretches so both
// columns finish level; subscriptions move into a table and Tui can add,
// change and cancel them.
// 3.10.0 — the contract PDF is redesigned (white, black and white only, the
// website logo and font, one heading size), and the default contract wording
// is a saved template that can be edited in Documents or by Tui, which can
// also create and edit contracts.
// 3.10.1 — a Transactions card (the same as Finance's) under the dashboard
// money chart, the two sharing the left column's spare height; Xero token
// expiry is read from the token itself, and a failed Xero transactions fetch no
// longer caches as "no transactions".
// 3.10.2 — the transactions go back inside the money card, under the chart,
// and the two share the card's spare height.
// 3.11.0 — contracts are drafted fresh for each deal by a dedicated drafter on
// Claude Opus 5.5 with a New Zealand legal brief, instead of the default
// template being filled in every time. Tui reads the client first, then asks
// the deciding questions as a tap-to-answer popup; changes revise the same
// contract. The AI button in Documents is gone, and the chat's scroll bar no
// longer runs past the card's rounded corners.
// 3.11.1 — picking an answer in Tui's question popup only selects it; Next and
// Send answers move on. Questions are told to name the client and quote the
// real figures, with options that are final answers.
// 3.11.2 — the tab bar's highlight moves the moment a tab is tapped instead of
// waiting for the next page, and can no longer get stuck lifted after an odd
// touch.
// 3.11.3 — the question popup's selected answer is one accent outline, like a
// focused message field, instead of the focus ring stacked on the selection.
// 3.12.0 — client account setup emails work: they link to /portal/setup on
// this domain instead of Supabase's redirect (which landed on localhost), and
// the link survives mail scanners. Clients can reset a forgotten password and
// change it from the portal.
// 3.12.1 — contract PDFs repeat the separator under the date on every page.
// 3.13.0 — security pass. The old Prisma tables are locked (they were readable
// without a login), client accounts can no longer reach admin actions or
// settings, anon database privileges are gone, secrets compare in constant
// time, security headers are on, Next.js is patched (16.4.0), and passwords get
// a live strength meter plus server-side strength and breach checks.
// 3.14.0 — deleting a client is checked and removes their portal login too;
// the Application card asks the same questions, with the same dropdown answers,
// as the form on tuimedia.nz; Tui's thinking and search animations are redone,
// and empty results no longer say "0 jobs". start-dev.sh points at the right
// folder.
// 3.15.0 — contracts are shorter (3 to 4 pages) and written for each project,
// with Arlo's rules built in: rollover only when Tui Media or the weather
// cancels, 14 days' notice to end, no deposit on monthly work, delivery and
// feedback through the client portal, and stated defaults instead of blanks.
// The contract names the client's legal entity and main contact; Tui asks for
// anything the client record is missing (no question limit, typed answers
// allowed) and saves it. The manual contract maker and template are gone.
// 3.15.1 — contract PDF: the gap under the header rule is the same on every
// page, not just the ones that open with a heading.
// 3.15.2 — Tui's working text has a real light passing through it: a bright,
// softly glowing band sweeps across the label and rests, instead of a
// gradient that flickered past.
// 3.15.3 — contract questions: Tui is told what every contract already
// decides (notice, rollover, deposits, turnaround, invoicing and the rest) and
// stops asking about them; any number of questions, with follow-ups when an
// answer is unclear or "I don't know".
// 3.15.4 — contracts open with an "At a glance" summary of the whole deal,
// then 8 short plain sections: about 4 pages with the cover instead of 7,
// keeping every clause that actually protects Tui Media.
// 3.16.0 — Tui keeps working when you change page (the conversation lives in
// a tab-wide store, not the page); "+N more" in Your week opens the rest;
// Documents is a plain list (the generator is gone, Tui drafts contracts); and
// every loading screen was checked against its page: the Clients, Money,
// Calendar and Settings ones corrected, and job, client and document records,
// the new-job and new-client forms and Tui now have their own instead of
// showing their parent list's.
// 3.16.1 — contracts stay short: the drafter is told the lawyer cuts
// (no definitions, no survival clause, ownership in two clauses, the legal bits
// in four), and a draft over 1,100 words gets one automatic tightening pass
// before it is saved. Revisions default to 2 rounds per video.
// 3.17.0 — contracts fit on 2 to 3 pages: no cover page, tighter type, and a
// 550 to 850 word brief with a clause budget per section (6 pages before).
// 3.17.1 — monthly contracts start the day both sign and have no end date,
// instead of leaving a [start date] blank.
// 3.18.0 — Tui has a long-term memory: tell it how you work ("a reel takes me
// an hour") and it remembers on the dashboard and Telegram. Settings → Memory
// lists everything it knows, grouped, with edit, delete and add.
// 3.19.0 — calendar events link to a client and a job: pick them when adding
// an event or change them on an existing one, Tui does the same by chat, and
// the links open the client or job. The invoice Send card is green and reads
// "Email invoice INV-0168 ($200.00) to Sky Automotive" instead of showing an
// id, and Tui no longer asks "want me to send it?" before showing it.
// 3.19.1 — the Tui thread stays pinned to the newest message instead of
// sometimes ending just above it.
// 3.20.0 — Tui drafts proposals too, written by the same Opus drafter as
// contracts and saved as a draft on the job. Both now start with one complete
// popup built from the record (the same full checklist every time, what the CRM
// knows as the first answer) and the drafter will not run until every answer
// is in, so one prompt gets the document right the first time. Proposal edits
// after that are free and instant, with no redraft.
// 3.21.0 — proposals cleaned up end to end. The editor has Edit and "What the
// client sees" tabs, a status card and Download PDF. The client's proposal page
// reads like a letter with the price up top and a sticky Accept on phones, and
// can be downloaded as a PDF laid out like the contract. Sent proposals now
// show in the client portal. The proposal drafter writes in Arlo's own voice,
// learned from his sent emails.
// 3.21.1 — redeploy of 3.21.0.
// 3.22.0 — email templates removed from Settings. The nine client emails are
// now written in Arlo's voice and live in lib/email.ts.
// 3.22.1 — Tui can no longer leave a blank "Proposal" or "Contract" document
// on the Documents page; those requests go to the proposal and contract flows.
// 3.23.0 — proposals can offer packages to pick from (2 videos a month for
// $300 or 4 for $500) instead of adding every line into one total: no total is
// shown, the headline reads "From $300 a month", and accepting does not set a
// job price. The proposal editor's side panel now lines up with the page.
// 3.23.1 — proposal editor: Save sits in the header instead of floating over the page, the Ask Tui tip is gone, spacing is one rhythm, and the PDF's next step is plain text.
// 3.24.0 — travel fees are asked in the proposal and contract intake (named places, flat fee beyond them) and written as a plain sentence in Payment terms and the contract's fees clause, not as a grey "Not included" footnote.
// 3.24.1 — proposal Save and Send to client work from any tab and always say what happened (saved, sent, or why not). Send saves unsaved edits first; a failed email no longer looks like a failed send.
// 3.24.2 — proposals are listed on the Documents page with their status. Dates everywhere are read in NZ time, so a document made on the morning of the 14th no longer shows as the 13th. Blank documents cleared out.
// 3.25.0 — Tui can read the text of emails in hello@tuimedia.nz (read-only, never marks as read) to summarise the inbox or a thread when asked.
// 3.26.0 — Tui can update every client detail (first contact, retainer, application answers and more) and fills gaps from emails on its own. Lifetime value counts booked jobs, not just paid Xero invoices, and pinned Xero contacts are linked again.
// 3.27.0 — Your week reworked: every row has Done and Snooze (a week), Done on a task ticks it, quiet leads, stalled jobs and unanswered proposals drop off after 21 days, missed deadlines after 14, and the videos-owed line comes back only when the count changes.
// 3.28.0 — a small month forecast on the dashboard Money card: what is in, what is invoiced and due, and booked work and retainers still to come.
// 3.29.0 — the contract drafter works from the job: a one-off event is drafted as an event even for a retainer client, the questions fit the kind of contract (event date, hours, turnaround) with the quote and venue to tap, and the drafter reads the job notes and client emails and checks its own draft (full signatory name, fixed liability cap, consistent wording).
// 3.30.0 — the contract in the client portal is cleaned up: a quiet row with a status pill, the contract on its own sheet, and signing at the end of it with the typed name as the signature. Contracts drafted shorter: 400 to 600 words, 14 clauses at most, 2 pages with signatures.
// 3.31.0 — Tui can send a client their portal login (or a password reset), and send a proposal or a contract to a client, the last two behind a Send button like invoices. Yearly subscriptions (period, renewal month) with Affordable Domains added at $115.95 a year, counted at a twelfth in the monthly total. Login screens use the bird mark from tuimedia.nz.
// 3.31.1 — the "document signed" email shows the signature in the brand font instead of a handwriting face.
// 3.31.2 — monthly subscriptions show /mo after the amount, like the yearly ones show /yr.
// 3.31.3 — Supabase requests give up after 10 seconds, so if Supabase stalls a page shows its "couldn't load" state instead of loading forever.
// 3.32.0 — the business health report no longer looks at Instagram, and website enquiries for an event video are filed as one-off work, not video ads.
// 3.33.0 — phone: the bottom tab bar is replaced by a top bar with a menu button that opens a side drawer listing every page (Tui and Retainers included). Pinch and double-tap zoom are off, and tapping into a text box no longer slides or leaves the page out of place: the app shrinks to the space above the keyboard instead.
// 3.34.0 — phone: pages scroll under Safari's address bar instead of stopping at a dark band above it, the top bar is solid and sits lower so the logo and Tui button are sharp, and the money graphs can be tapped and dragged to read a month (Finance shows more months too). Standard menu icons, a robot for Tui everywhere, and small animations on every icon.
// 3.35.0 — Tui AI is called Assistant in the menu and on its pages. On a phone the Assistant page no longer bounces or judders when dragged, the starter questions are gone, and the Today panel is just a message box until you ask something. Settings memory reworked: add first, each kind of memory opens on tap, tap a memory to change or forget it. Tapping a calendar event on a phone brings its details into view.
// 3.36.0 — phone: the home-screen app opens on the bird logo instead of a blank screen (re-add it to the home screen once to pick this up). Swipe in from the left edge to open the menu and swipe it away to close, pull down to reload a page, and short pages no longer judder when dragged. The calendar is a month grid with a dot per event, the Today assistant box is bigger with the bird in it, and the Assistant page runs to the bottom of the screen. The assistant starts a fresh conversation after 24 hours (saved memories stay).
// 3.37.0 — clients have a kind of work: Social media, Commercial, Events, Weddings or One-off (Events and Weddings are new), filled in for every client with jobs to go on. Telegram is gone from the CRM. Phone: long job names stop at one line so the status stays beside them, lists and tabs no longer wobble, and the menu runs to the bottom of the screen.
// 3.38.0 — the Today assistant and the Assistant page are now the same conversation (one thread, reset after 24 hours). The assistant replies in one short sentence and, when it adds a client, job or event, fills in only what you said instead of padding notes.
// 3.39.0 — the client portal has a Your Content card: this month's videos delivered out of how many, where the month is up to (shoot, editing, delivered), the next shoot, shoots done, and videos still to come from earlier months. Same counts as the Retainers page.
// 3.40.0 — clients can be marked Volunteer (shows instead of $0), and a retainer can have no set number of videos, so nothing is counted as owed. Client portal: the Shoot, Editing, Delivered steps span the card evenly, and videos play in their own shape, so 9:16 Reels and TikToks, 4:5 and square sit properly instead of in a wide black box.
// 3.41.0 — retainer months set themselves up: each day the CRM makes the current month's content job ("December Content", one deliverable per video owed) for every active, unpaused retainer, once per client per month, so a deleted month stays deleted. It checks Xero's repeating invoices instead of raising its own (they already bill on the 1st), and Today says what was made, who was skipped and why, and any retainer billed wrong or not at all.
// 3.42.0 — the contract popup looks up the client's legal name on the Companies Register while earlier questions are answered, then asks you to confirm it: tap the company it found (entity type company) or the sole trader line when no company matches. Ownership, portfolio, 2 revision rounds, invoices due in 7 days and keeping the deposit on cancellation are the same in every contract and are no longer asked.
// 3.43.0 — four workflow pieces. Wedding enquiries from arloradford.nz land as a lead with a "<names> Wedding" job, a calendar check on the date and a drafted reply (prices, $500 to hold, two times to meet) behind a Reply button on Today. A Leads page works the 02 Leads mail folders and the pitches in Sent into Reply, Nudge, Later and Gone quiet, with nudges drafted in Arlo's voice. Every shoot has a Shoot pack (address, contact, brief, recent emails, a shot list Claude writes and saves), on Today from 3pm the day before. Tui Media's Instagram gets Tuesday and Friday slots on the calendar, with Today flagging a due or missed post and one tap to log it.
// 3.43.1 — the Jobs list is grouped by client (A to Z), newest job first within each client, so a client's jobs sit together.
// 3.44.0 — clients can be Tui Media or Arlo Radford (Brand on the Details tab). Arlo Radford clients see that name and wordmark across the portal and its sign-in pages, emails (sender name only), document and proposal PDFs, the proposal page and the signature block, plus one line saying invoices come from Tui Media. Tui Media clients see no change; arloradford.nz enquiries come in as Arlo Radford.
// 3.45.0 — contracts are the same approved fixed terms for every client (terms version 1: ownership once paid, portfolio, 2 revision rounds, invoices due in 7 days, deposit kept if the client cancels, rebook first if we cancel, 14 days' notice on monthly work) under an At a glance summary filled from the popup answers. The Opus drafter no longer writes new contracts; a change edits the summary and reassembles, so the terms never drift. Checks before saving: fee, legal name, signatory, deposit at most half the fee. 2 pages with signatures, and Arlo Radford clients get the Arlo Radford party line.
// 3.46.0 — adding a client with an email sends their portal login straight away (a box on the form to skip it) instead of a silent welcome email, then opens their record with a toast saying it went or didn't. The record shows where their login is up to (not sent, sent but not set up, set up with last sign-in), and hello@ gets a "Portal set up" email when a client chooses their password.
// 3.47.0 — Tui invoices itemised (one line per charge, travel its own line), always sets a reference, due in 7 days. Travel is now $1/km return beyond 15 min of Nelson across intake, proposals and contracts; proposals say invoices are due in 7 days. Invoices are one per job at full price with no "full fee" or deposit wording, since Arlo uses Xero's Request deposit.
// 3.47.1 — Leads: cold pitches get one nudge then go quiet; cold threads go quiet after 14 days unanswered by Arlo or 30 days silent from them. Warm leads keep their place.
// 3.48.0 — Arlo Radford clients get arloradford.nz's look: the portal, its sign-in pages, the proposal page and every client email in paper and ink, Gambetta headings with an italic word, General Sans, hairline rows, square ink buttons and the site's ink footer. Tui Media's portal and emails are unchanged.
// 3.49.0 — the assistant remembers what it looked up: each reply keeps a short note of what its tools found (job and client ids, statuses, dates, amounts), so a follow-up about the same job or client answers straight away instead of searching again. New travel tool: give it an address, venue or town and it works out the driving km there and back from 178 Collingwood Street and the charge at $1/km, every job, no free zone. The assistant's picture of the business is brought up to date (the Start/Grow/Scale monthly package for builders, Arlo Radford as brand films and commercial, fixed contract terms, what the CRM does on its own). When it drafts, edits or is about to send a Xero invoice, a card under its message shows the invoice as Xero has it (contact, reference, dates, every line, total) with an Open in Xero link, and editing an itemised invoice keeps every line instead of collapsing it to one.
// 3.50.0 — a sweep for bugs, speed and the site's form fields. Security: Next.js 16.4.0 to 16.4.6 (two critical remote-code-execution holes and a server-action denial of service fixed upstream), plus zod. Dates: Xero invoices, time entries, meeting notes, document dates and the date stamped on a signed contract came out as yesterday before 1pm, because they read the UTC clock; the Monday briefing never listed that day's events; on the 1st before 1pm the calendar opened on last month and Finance's last month was two months back. All read NZ time now. A repeat website enquiry no longer resets a client's first contact date or overwrites the name, brand and kind of work Arlo set, and matches their email whatever its capitals. Settings and retainer client records load in one round of queries instead of two or three. Form fields match tuimedia.nz: the site's brighter hairline edge, 24px inset, muted resting label, an accent star on required fields, red edge and written note for errors, accent checkboxes, and dropdowns with the site's solid rounded list, muted options and tick.
// 3.51.0 — Tui can edit Xero contacts: rename one, set the email invoices go to, the phone, the person, or the postal address printed on invoices. Only the fields given change, and a rename shows on every invoice for that contact.
// 3.52.0 — Tui can set up, change and stop Xero repeating invoices (monthly retainer bills), and list them with their lines, schedule and auto-email. Every write waits for Arlo's Confirm button, and a second repeating invoice for the same contact is refused. Xero cannot edit one in place, so a change makes a corrected copy (keeping auto-email, item codes and the next date) and deletes the old one only after the copy exists.
// 3.53.0 — the Tui chat box stays open while Tui is working. Anything sent mid-task waits under the conversation (dashed bubble, "Sends when Tui finishes", with an x to cancel it) and goes out as one message the moment the turn ends; whatever is being typed at that point stays in the box.
// 3.54.0 — Tui's chat starts fresh every day at midnight NZ time (it was a rolling 24 hours), and typing /clear in any Tui chat box starts it again straight away, for Tui too: earlier messages drop out of every screen and out of what Tui reads. Nothing is deleted. A /clear typed while Tui is working runs when it finishes.
// 3.55.0 — Arlo Radford clients' portal and its sign-in pages go dark, like arloradford.nz's hero: paper on ink, the wordmark centred at the top, and a small copyright line in place of the footer. Next shoot is its own block, the date set large in Gambetta between two hairlines with the time, project and how long to go under it, and it now shows the right day (a 30 January shoot was showing as Sunday 31 January for every client, Tui Media too, because the day was converted to NZ time). The proposal page stays light, and Tui Media's portal looks the same.
// 3.55.1 — Retainer paused from on a client is a month dropdown instead of a date picker.
// 3.56.0 — Photos on the client portal. A Photos tab on each client takes as many photos as you drop in (straight to R2, four at a time) and they show in that client's portal as a gallery: tap one to open it full screen, arrow through, download the original. Nothing to approve, and the retention sweep leaves them alone. Remove one from the same tab.
// 3.56.1 — Tui's working state is one line instead of a stack: an orb with a sweeping ring and the current step's name, which slides over as each step starts. When it finishes it folds to a tick and a step count (red if something failed) that opens the full list on tap.
// 3.56.2 — Tui's working line now works like Claude's: a coral star that steps from a dot to a full burst and back, the step name in coral with a warm light through it and an ellipsis, and the seconds elapsed from 3s on.
// 3.56.3 — Tui's working mark is three accent circles that gather into one, spread and swell out of step while the group turns, in place of the coral star. The step name is back in the accent colour.
// 3.56.4 — one activity line per Tui turn instead of one per bubble: "Thinking" changes in place to each step's name, goes back to Thinking between steps, and folds to one tick and step count for the whole turn when it finishes.
// 3.56.5 — Tui no longer writes an opener ("Checking Xero.") before a tool on the dashboard, since the activity line names each step itself, and if one slips through the chat drops it instead of leaving it as its own message.
// 3.57.0 — shoot locations on every job. The location field searches addresses and businesses as you type (Google Places once GOOGLE_MAPS_API_KEY is set, OpenStreetMap until then), works out the return km from home by road when you pick one, and an Add location button takes a second or third site for retainer months. Each site can have its own shoot day, and /api/mileage downloads the tax year's trips as a CSV for the mileage log. Existing free-text locations carry across and get a one-click Work out km.
// 3.57.1 — Adding several photos to a client's portal uploads all of them. iPhone HEIC photos were silently skipped in Chrome (it gives them no file type), so only the JPEGs went up; they are now converted to JPEG in the browser so they show on any device, and anything that isn't a photo is reported instead of quietly dropped.
// 3.57.2 — A job deliverable's Upload file takes several files at once, picked or dropped, and lists them before uploading. It used to keep only the first, so ten headshots went up as one. They upload one after another with an "N of M" line, and the client gets one email for the batch, not one per file.
// 3.57.3 — Deliverable uploads: a deliverable with more than three files shows one line ("12 files · 10 sent, 2 viewed") that opens to the full list, and files waiting to upload list the first three and "and 9 more". A batch uploads four files at a time instead of one by one, under one progress bar for the whole batch that starts at 0 and only moves forward. Opened file lists use one line per file with a smaller status picker.
// 3.57.4 — Photos in a deliverable show in the client portal as one gallery (tap for full size and download) with one Approve all, instead of a full-width card per photo with its own Approve. Approving the set, or the client opening the portal to new files, sends one email rather than one per photo. Videos and other files are unchanged.
// 3.57.5 — The portal photo gallery shows small previews instead of the full-size files, which left a big shoot (116 headshots) as empty squares while gigabytes downloaded. Each photo gets a ~640px preview in R2 when it is uploaded; older photos get one the first time they are viewed. Full size still opens on tap, with the preview behind it while it loads.
// 3.57.6 — The marketing email now also goes out when a client approves a photo set with Approve all: one email per set, linking to a page of the approved photos to download. A single approved photo or file gets the right wording instead of "Download the video".
// 3.57.7 — Portal photo previews actually load: tiles pointed at previews that had not been made yet, and the page is server-rendered, so the broken image happened before the fallback could react and every tile stayed a broken icon with its filename printed over it. A thumb_ready flag now sends unmade previews straight to the route that makes them, tiles recover from errors that happen before the page wakes up, and the filename text is gone. Videos show their first frame before playing.
// 3.58.0 — Portal photo sets: tapping a photo opens it full size again (the viewer was positioned inside the card, whose contain: layout trapped it above the screen; it now renders on the page body). Download all, and Select to tick the photos to download.
// 3.58.1 — Revisions on a job are grouped under the video they're for, adding one lets you pick the video, and the Monday briefing names the video too.
// 3.58.2 — Download on a job's delivered file saves the actual video: it was a blank link, so the browser saved the dashboard page under the video's name. Download links also keep macrons and dashes in filenames.
// 3.59.0 — Template cleanup and a deep visual and mobile pass. Money and Finance are one page, icon animations and the Leads tab are gone, and backend bugs are fixed (duplicate proposal emails, Xero failures read as "nothing owed", calendar dates a day early). Revisions name the exact video or photo, extra people can be added to a client's portal, the marketing login is removed, every dropdown is the app's own (lint enforced) with no scrollbars, whole rows open their record, Volunteer moved into Type, and the Jobs list shows the client's type.
// 3.60.0 — Email and calendar run through Google. Client emails send from the connected Gmail account and replies come back to it, the inbox is read through Gmail (read-only), and one Google Calendar syncs both ways with the CRM. Connect it in Settings. Resend, IMAP and iCloud are removed.
// 3.61.0 — The marketing email is gone. A client's Details tab has Other people instead, with a + to add more: each gets their own login, the same portal access as the main contact, and the same emails (deliveries, approvals, revisions, proposals, documents, reminders). Their replies file under the client in Your week.
// 3.61.1 — The delivery email names the video that was delivered, not just the project. A client's Photos tab also lists photos uploaded to their jobs (they only showed on the job), labelled with the job's deliverable.
// 3.61.2 — Settings has a Turn off the reminder checkbox under Retainer Invoicing, which hides the retainer invoice day banner on the Money page.
// 3.62.0 — Raw files: upload with the version set to Raw Files and the portal shows them as a compact grid of small tiles (videos play in the viewer), with Select and Download all, and no Approve or reminders. The portal is faster with lots of files: download links are signed without the AWS SDK and stay the same for a day so thumbnails cache, videos only load near the screen and show a poster frame (grabbed at upload, and backfilled for existing videos), and past four files a deliverable shows the rest behind Show all.
// 3.63.0 — Drop photos, videos and files into Tui (drag, paperclip or paste). They upload as soon as they're dropped, Tui can look at them (the photo, or frames through a video, read by Sonnet) and give notes, and it can put them in a client's portal under a job's deliverable or in their Photos, behind a Send button. Unused drops are cleared after three days.
// 3.63.1 — When the browser can't open a dropped video or photo, the server reads the frames from the uploaded copy with ffmpeg (and makes the portal poster), so Tui still sees it.
// 3.63.2 — A client approving or downloading a batch of files sends one approved email (to them and to Arlo) per job every two hours, not one per file: 58 clips downloaded in a row had sent 58 of each.
// 3.63.3 — Approving or downloading a Final Delivery no longer tells the client "I'll get your final files sorted and send them through shortly": they already have them, so the email says the files stay in the portal instead.
// 3.64.0 — One-tap actions on client emails in Your week. When an email agrees a date, asks to move a booking, or asks for something by a day, the row shows a button with what it will do written beside it ("Add meeting to calendar · Plan December shoot, Tue 22 Dec, 9:30am"): one tap adds the event (linked to the job, synced to Google Calendar), moves the booking, or adds a reminder, with Undo. Your week is tidier too: snooze and done only show on the row under the pointer, and bookings and things waiting on you have their own small labels. Tui can now change Your week: waive a retainer month (it then owes nothing on Your week, Retainers, the client record and in Tui's own answers, and shows as waived), see the rows as you see them, and put one away.
// 3.64.1 — A suggested action on a client email takes the row's button slot in place of snooze, done and Open client, styled as a plain row button (no sparkle pill), with what it will do on the line under the sentence.
// 3.64.2 — The browser tab icon is round, the bird on a navy circle like Apple's.
// 3.64.3 — The tab icon is now the navy bird on a white circle, so Safari's dark tab bar no longer puts a white plate around it.
// 3.65.0 — Jobs have no Archived status any more. Delivered (or Handed over) is the end of a job, and finished jobs move off the Active list to a new Done tab by themselves. Cancelled is for a job that never went ahead, and Money and the forecast ignore it. Old archived jobs became Delivered, or Cancelled where nothing was ever delivered. Finished jobs stay on the client portal for 60 days, then drop off.
// 3.66.0 — You can always tell who in a client's portal did something. Everyone at a client gets the same emailed link, so on that link the portal now asks "Who's this?" (a button per person, remembered on that device, with Not you? to change it) and the revision form asks Who's asking?. Signed in, it already knows. The name goes on the revision, the job's activity, notifications, Your week ("Sam Smith at Bainbridge wants revisions") and Tui, and into the emails: Arlo's say who asked or approved, and the ones everyone at the client gets say whose request it was ("your revision request from Sam Smith") and quote what they asked for. Approvals, downloads and views are named the same way. Before, anyone on the link was credited as the main contact.
// 3.67.0 — The daily follow-up emails stop nudging the wrong people. A video nudge only counts the latest upload on each video (an old first cut replaced by an approved revised cut no longer reads as waiting), and a job is left alone while a revision is with Arlo. Shoot planning nudges only go to active retainer clients, and nothing automated goes to a lead with no job, to one of Arlo's own addresses, or to a client marked test or junk with the new button on the client record. The follow-up route takes ?dry=1 to show who would be emailed without sending.
// 3.67.1 — A website enquiry for monthly content is no longer saved as a retainer client, so enquiries stay off the Retainers page and out of the retainer counts. What they asked for is still on the record, and Tui still drafts them a monthly contract. Set the client type to Social media when they sign up.
// 3.68.0 — New Client asks the same questions as the form on tuimedia.nz, in the same words and order (what the business does, which package, when to start, contact details, anything else), with the CRM's own fields underneath. Client Type starts blank rather than Commercial. A website enquiry now saves the package they picked and their phone number in their own fields instead of only in the notes. Every checkbox is the CRM's own (components/CustomCheckbox.tsx), and Retainer Invoicing in Settings no longer squashes on a phone.
// 3.70.0 — The Tuesday and Friday Instagram posts are off the calendar (the reminder in Your week stays). Tui can now do nearly everything the dashboard can: change settings, hide or bring back any kind of Your week row, shoot locations and their distances, shot lists, delivered files and client photos, extra portal logins, revisions, all the job fields, leads, and run the mail, calendar and Xero total syncs. Anything that emails a client still waits for a tap on Send.
// 3.70.1 — Tui knows the Instagram reminders are switched off, in Your week as well as on the calendar.
// 3.71.0 — Claude can upload a video from Arlo's Mac to a deliverable, up to 5 GB, as a draft with a page to watch it on. Not Sent is now a real draft: the client can't see it until it is sent.
// 3.72.0 — Claude can send an uploaded video to the client: it goes in their portal and they are emailed once. A delivery email that fails is now reported as failed.
// 3.72.1 — The email after a client approves a video no longer says the final files are still to come: what they approved is the final file.
// 3.73.0 — Your week looks after itself. A client email whose button you have used clears the next day (the Brook Sanctuary row sat there four days after the shoot), and so does one whose booking is already on the calendar. After a shoot it asks whether it happened and, if there is no address, where it was; a shoot that didn't happen stops counting toward the client's month and the mileage log. It only asks when the CRM can't already tell. Fixed: a morning shoot could be missing from Your week on its own day, saving a job with no shoot date deleted shoots logged against it, Tui read Your week a day ahead, and logging a shoot that was already booked added a second one. The "just a nudge" email no longer goes to a client who has approved every video but has photos on the job (Bays Joinery got one over five headshots), or about a job marked delivered, and it names the videos it means.
export const APP_VERSION = '3.73.0'
