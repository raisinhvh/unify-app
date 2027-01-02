---
name: creative-styles
description: "Make, change, fix or remove a style for Creatives, the part of Unify where agents make thumbnails and videos. Use whenever the user asks for a thumbnail, video or creative style, or wants Creatives to work in a certain look."
---

# Styles for Creatives

A style tells the agent of a creative how to work. It is a folder of plain files, and every creative the user starts with
that style gets a copy of all of it. The user picks it in Creatives under New creative.

## Where they are

`~/.unify/creatives/styles/<id>/`, one folder per style. (`~/.unify` is Unify's data folder; `UNIFY_HOME` overrides it.)

- List that folder to see the styles there are. It may not exist yet; create it then.
- `<id>` is the name in lowercase with dashes, such as `clay-giants`. Never rename the folder of an existing style:
  the creatives made with it know it by that id.
- You may write there without asking, with your normal file tools.
- Creatives already started have their own copy, so changing or removing a style never disturbs them.

## The folder

At most 200 files, 100 MB and 4 levels of folders. Hidden files and links are ignored.

- `STYLE.md`, required, directly in the folder. It starts like this, and below it says how to work, in at most
  40,000 characters:

  ```
  ---
  name: Short name
  description: One or two plain sentences for the user.
  kind: video
  cover: images/look.jpg
  ---
  ```

  - `name`: required, at most 60 characters.
  - `description`: at most 300 characters. Always write one, it is shown on the card.
  - `kind`: required, `video` or `thumbnail`.
  - `cover`: optional, a PNG, JPG or WebP from the folder that shows the look at a glance.
- Other `.md` files for parts that are only sometimes needed, such as `pacing.md`, `colours.md` or `checklist.md`. Say in
  `STYLE.md` when to read each one.
- Pictures that show the look: references, stills, palettes, good and bad examples. Name them clearly and say in
  `STYLE.md` what to take from each.
- Anything else it needs: fonts, sounds, music, overlays, scripts. Paths are relative to the folder.

## Making or changing one

- **New:** build the whole folder in this chat's storage folder first. When it is finished, check that no style has that
  id yet, then copy it over in one go, so the user never sees a half-made style.
- **Change:** read the style first, then edit its files in place. For a big rework, copy it to the chat's storage, work
  there, and copy it back when it is finished. Delete files the style no longer uses.
- **Remove or replace:** only when the user asked for that style to go.

Creatives reads the folder again when your turn ends. A style that breaks a rule above is shown there as not usable, with
the reason, so go through the rules once more before you end.

## What makes a good one

1. Find out what the user likes. Look at pictures, recordings or channels they give you, and ask for references or the
   two or three choices that matter most when you have nothing to go on.
2. Write how to make the look, not one picture or video. The subject comes from the brief of each creative.
3. Be exact where it matters: colours as hex, type and sizes, composition, light, and for videos the structure, clip
   lengths, transitions, movement, titles, sound and loudness. Give the order of work, what to check at the end and what
   to avoid.
4. Put in real pictures. A few good ones say more than a page of text. `generate_image` can make them if you have it;
   look at each one before you keep it.
5. Only use files the user may use, and never put private information in a style.

## What the agent of a creative can do

Only ask for what it can:

- Layers of pictures, text and colour or gradient fills, each with place, size, rotation, crop, opacity and blend mode.
- Effects on a layer or on everything: `color`, `blur`, `outline`, `glow`, `shadow`, `vignette`, `bloom`, `grain`.
- In a video the layers are clips on tracks: recordings, stills, text, music and sounds, with trims, speed, volume, fades,
  and keyframes for place, size, rotation and opacity. It can look inside recordings and hear where they are loud.
- Transitions: `cut`, `fade`, `slideLeft`, `slideRight`, `slideUp`, `slideDown`, `rise`, `zoom`, `pop`, `blur`.
- A 3D scene made with Blender, rendered into layers or clips. Mention Blender only when the style needs it: the user is
  then asked to install it.
- Unify's other tools, such as image and sound generation, toolpacks and its own scripts.

It always works in layers the user can change, and saves steps by itself. A style need not repeat that.
