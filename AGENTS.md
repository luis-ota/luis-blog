# luis-blog — rules for posts

Every post in `posts/<slug>/<slug>.md` must:

1. **Thumbnail (required):** frontmatter `img: /images/<slug>/cover.<ext>`
   pointing to an existing image file in the same folder. This is the image
   shown in the post list on the home page; without it the desktop card
   layout breaks and OG/Twitter tags point at the fallback image.
2. **Inline image (required):** at least one image inside the post body
   (`![alt](file)`, file in the same folder), separate from the frontmatter
   thumbnail. Reusing the cover file as the inline image is acceptable.
3. **English (required):** title, description, body, headings, tables and
   image captions in English, lowercase style. Never translate code blocks,
   commands, logs, proper names, URLs or paths.
4. **Music (if it fits, never required):** a Spotify/SoundCloud embed iframe
   near the top, right after a "Listen to … while reading!" line. A
   "Listen to ..." line without the embed is a bug.

Rules 1, 2 and the music pairing are enforced by `lib/validate-posts.ts`,
which runs as part of `bun run prebuild` (and therefore `bun run build` and
CI). Rule 3 is enforced by a coarse Portuguese heuristic in the same script
plus editorial review. Do not disable the validation to ship a post —
add the missing thumbnail/inline image or fix the text instead.
