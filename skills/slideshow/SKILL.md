---
name: slideshow
description: "Make TikTok/Instagram photo slideshows (carousels) that look like real posts: realistic phone photos, crisp captions, a slide strip and a posting calendar shown right in chat. Use for any request like 'make a slideshow/carousel/post for my app', 'remake this TikTok', or 'plan my posts'."
metadata: { "openclaw": { "emoji": "🎞️", "requires": { "bins": ["node"] } } }
---

# Slideshow

People ask casually ("make a slideshow for my running app"). You do the craft. The result should be
indistinguishable from a real creator's post: real-looking phone photos, short native-sounding captions,
clean typography. Never ask the user for things you can decide; state your choices in one line.

Script: `{baseDir}/scripts/slides.mjs` (run with `node`). Work in a folder under your workspace,
e.g. `slideshows/<brand>-<topic>/`.

## 1. Decide the post (no questions)

- **Angle.** One clear promise a scroller wants: a list ("5 things I wish I knew…"), a before/after, a day-in-the-life, a "what I eat", a myth-bust. If the user gave a TikTok link, keep its structure and topic, change everything specific to the user's brand.
- **5–7 slides.** Slide 1 is the hook (≤ 10 words, lowercase is fine, a quote works well). Middle slides each deliver one thing. Last slide lands softly with the brand name. Never promise "5 tips" and deliver 4.
- **Voice.** Write like a creator, not a brand: short, specific, a little personal ("the one I actually make"). No hashtags or emojis on slides. Don't invent product features, stats or results.

## 2. Pick a style per slide

`node {baseDir}/scripts/slides.mjs styles` lists them:

| style | looks like | best for |
|---|---|---|
| `tiktok` | white bold text, dark outline, over a full photo | hooks, quotes, simple statements |
| `highlight` | huge outlined headline with coloured words + short list | tips, study/fitness methods, "works best for" |
| `labels` | small italic white tags pinned on things in the photo | food, outfits, desk/gear setups |
| `editorial` | elegant serif title, small kicker and subtitle | calm, premium, wellness, closing slide |
| `card` | white card, serif title, grid of cut-out items with notes | guides, phases, checklists, "what to buy" |

Mix at most two styles in one post, so it feels like one creator made it.

## 3. Write the spec, then make the photos

Write `spec.json`. Describe each photo as a concrete scene: who, doing what, where, what light. Do not add
realism words or "no text" rules; the script adds them. Set `character` once so the same person appears
on every slide, and `look` for shared time/place/light.

```json
{
  "name": "Stride: what I wish I knew",
  "character": "a woman around 30, curly dark hair in a low bun, faded navy crewneck, black leggings, worn grey running shoes",
  "look": "6am, cool dawn light with warm streetlights, brick rowhouse neighbourhood",
  "slides": [
    {"style": "tiktok", "photo": "she sits on the edge of her bed holding her phone, alarm showing, lamp light", "title": "what I wish I knew before I started running before work"},
    {"style": "highlight", "photo": "running clothes laid out on a chair the night before, shoes underneath, keys on top", "withCharacter": false,
     "title": "Lay it all out the night before", "highlight": ["night", "before"], "subtitle": "Saves you:", "list": ["10 minutes", "1 excuse"]},
    {"style": "labels", "photoKind": "flatlay", "photo": "overhead of a tiny pre-run snack on a counter: half a banana, water, coffee", "title": "before the run", "labels": []}
  ]
}
```

- **Framing like a real camera roll.** Mix shots: at least one close-up where the face and expression fill the frame, one detail shot (hands, shoes, food, screen), one point-of-view shot (what they see), and mid shots. No more than two wide shots per post; in people shots the person fills at least a third of the frame. Say the framing in the `photo` text ("close-up of her face…", "POV looking down at…").
- `photoKind`: `candid` (default, people/places), `flatlay` (overhead food/objects), `cutout` (single object on white, for `card` items).
- `withCharacter: false` for slides without the person.
- `position`: `top`, `middle` or `bottom`. Keep text off faces and hands.
- `card` slides: `items: [{"name", "note", "photo"}]`; each item photo is generated as a cut-out.
- Already have a photo (user upload, earlier slide)? Put its path in `image` instead of `photo`.

Then run **one** command; it makes every photo in parallel (about 1–2 minutes) and writes the image paths back into the spec:

```
node {baseDir}/scripts/slides.mjs photos spec.json
```

Use this script, not the `image_generate` tool: the tool finishes in a later turn, and you need the photos now to finish the post.

## 4. Place labels (only for `labels` slides)

```
node {baseDir}/scripts/slides.mjs grid photos/slide-03.png
```

Open the grid image with `read`, find each object, and set its label `x`/`y` (percent from the left/top) so
the tag sits on or right beside that object.

## 5. Render and check

```
node {baseDir}/scripts/slides.mjs render spec.json --out slides
```

Open `slides/carousel.png` with `read` and check honestly:
- Is any text over a face, or hard to read? Change `position` and render again.
- Does a photo look fake (warped hands, extra fingers, mangled background text, plastic skin, an inconsistent person)? Rewrite that slide's `photo`, delete its `image` field, then run `photos` and `render` again. Two tries at most, then say what's off.
- Is every word spelled right, and does the hook make you want to swipe?

## 6. Show it in chat: the slides are the reply

Keep the reply as clean as the post. Write at most one short line, then attach every slide in order,
each on its own line with **nothing between them**. Guild shows back-to-back images as one swipeable row:

```
Here's the Stride launch post.
MEDIA:/abs/path/slides/slide-01.png
MEDIA:/abs/path/slides/slide-02.png
…
```

No headings, bold labels, bullet lists, caption blocks or file paths in the reply. Save the post caption
to `caption.md` next to the spec and give it only when asked. Never write text between or after the images.

If you are a worker reporting to the Chief, end your result with those `MEDIA:` lines. The Chief must repeat
them in its own reply, unchanged and together, because a worker's images don't reach the main chat by themselves.
The Chief's reply follows the same rule: one short line, then the row. Notes from the team (review details,
plan rationale) stay in the workspace files.

Optional, when `show_widget` is available in this turn: `node {baseDir}/scripts/slides.mjs widget spec.json`
writes `slides/widget.html` (a compact strip). Load it in code mode, since it's too big to type:
`await show_widget({ title, widget_code: (await exec({ command: "cat slides/widget.html" })).aggregated })`.

## 7. Schedule or post: answer with post cards

When the owner says "schedule it for 6:30" or "post both tomorrow at 9 and 6":

1. Create one Guild schedule (cron) per post at that time, saying "post the <name> carousel now" with the slide paths. That reminder is the schedule. Nothing goes to TikTok by itself unless a publishing account is connected and the owner approves.
2. Write `cards.json` and render the cards:

```json
{"cards": [{"title": "your before-work run starts the night before", "image": "slides/slide-01.png",
            "status": "scheduled", "when": "tomorrow, 09:00", "account": "@stride"}]}
```

```
node {baseDir}/scripts/slides.mjs cards cards.json
```

3. Reply with only the cards image: `MEDIA:/abs/path/post-cards.png`. One card per post; `status` is `scheduled`
   (a real schedule exists), `posted` (only after a real publish succeeded) or `draft`. `when` is short and local
   ("today, 18:30", "tomorrow, 09:00"). `account` only when a real account is connected.

## 8. Posting calendar (when asked to plan)

Write `plan.json`, then render it. This writes `calendar.png` (attach it with `MEDIA:`) and `calendar.html` (optional widget): two weeks with thumbnails, times and status dots.

```json
{"name": "Stride · TikTok plan", "start": "2026-11-30",
 "posts": [{"date": "2026-12-02", "time": "18:30", "title": "What I wish I knew", "image": "slides/slide-01.png", "status": "scheduled"}]}
```

```
node {baseDir}/scripts/slides.mjs calendar plan.json
```

Give each post a thumbnail (`image`): a finished slide, or the first photo planned for that post. `status` is
`posted`, `scheduled` or `draft`; mark `scheduled` only when a Guild schedule exists for it (step 7).
Reply with one short line and the calendar image.

## Reviewing someone else's slides (editor / reviewer role)

Open every slide PNG (not just the carousel), then judge two things and say which slides to redo and how:

1. **Would it stop a scroll?** Hook in ≤ 10 words that names a feeling or a promise; at least one slide with a real face and expression up close; at least two different framings and, ideally, two styles (e.g. `tiktok` hook + `highlight` or `labels` middles); a payoff on the last slide. Six tidy object shots in a row is a fail.
2. **Is it right?** Spelling, text off faces and out of the bottom 20% (TikTok's caption area), no warped hands or fake-looking skin, the same person throughout, no invented product claims.

Send concrete fixes (new `photo` text, new `position`, a different style), not general advice. Approve only when both are true.

## Rules

- All captions are rendered by the script. Never ask the image model to draw words.
- Don't claim a trend is "going viral right now" without evidence; say "inspired by".
- Remakes of someone's post: keep the format, not their photos or exact wording.
