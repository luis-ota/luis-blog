import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';

// Post rules (see AGENTS.md). Every post in posts/<slug>/<slug>.md must:
// 1. have frontmatter `img: /images/<slug>/<file>` pointing to an existing
//    image file in the same folder (the home/list thumbnail);
// 2. contain at least one inline body image with its file in the same folder;
// 3. be written in English (coarse PT heuristic below; code blocks, inline
//    code, URLs and proper names are stripped before checking);
// 4. music is optional ("if it fits"): a "Listen to ..." line must be
//    followed by a Spotify/SoundCloud embed iframe, but absence of music
//    never fails the build.

const postsDir = path.join(process.cwd(), 'posts');
const errors: string[] = [];

const PT_WORDS = new Set([
  'que', 'não', 'nao', 'quando', 'porque', 'também', 'tambem', 'isso',
  'esse', 'essa', 'sobre', 'depois', 'antes', 'onde', 'muito', 'ainda',
  'então', 'entao', 'você', 'voce', 'está', 'esta', 'são', 'sao', 'foi',
  'tinha',
]);
// Accented proper nouns that may legitimately appear in English posts.
const ACCENT_ALLOWLIST = ['bôa', 'musée'];

function stripCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ');
}

function checkLanguage(slug: string, body: string): void {
  const text = stripCode(body)
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\]\([^)]*\)/g, ']')
    .toLowerCase();
  const words = text.match(/[a-zà-ÿ]+/g) ?? [];
  const ptFound = new Set<string>();
  let ptOccurrences = 0;
  for (const w of words) {
    if (PT_WORDS.has(w)) {
      ptFound.add(w);
      ptOccurrences++;
    }
  }
  const density = words.length > 0 ? ptOccurrences / words.length : 0;
  if (ptFound.size >= 4 && density > 0.02) {
    errors.push(
      `${slug}: body looks like Portuguese (distinct PT words: ${[...ptFound].join(', ')}; density ${(density * 100).toFixed(1)}%) — posts must be in English`,
    );
  }
  let accents = 0;
  for (const ch of text) {
    if ('ãõçáéíóúâêô'.includes(ch)) accents++;
  }
  for (const ok of ACCENT_ALLOWLIST) {
    accents -= [...ok].filter((c) => 'ãõçáéíóúâêô'.includes(c)).length * (text.split(ok).length - 1);
  }
  if (accents >= 10) {
    errors.push(`${slug}: ${accents} accented characters outside code — posts must be in English`);
  }
}

function checkMusic(slug: string, body: string): void {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/listen to/i.test(lines[i])) {
      const window = lines.slice(i, i + 7).join('\n');
      const hasEmbed =
        window.includes('<iframe') &&
        (window.includes('open.spotify.com/embed') || window.includes('w.soundcloud.com/player'));
      if (!hasEmbed) {
        errors.push(`${slug}: "Listen to ..." line without a Spotify/SoundCloud embed iframe right after it`);
      }
    }
  }
}

const slugs = fs.readdirSync(postsDir).filter((entry) =>
  fs.statSync(path.join(postsDir, entry)).isDirectory(),
);

for (const slug of slugs) {
  const folder = path.join(postsDir, slug);
  const mdFile = fs.readdirSync(folder).find((f) => f.endsWith('.md'));
  if (!mdFile) {
    errors.push(`${slug}: no .md file in folder`);
    continue;
  }
  const { data, content } = matter(fs.readFileSync(path.join(folder, mdFile), 'utf8'));
  const body = stripCode(content);

  // 1. Thumbnail (frontmatter img, local file in the same folder).
  const img: unknown = data.img;
  const expectedPrefix = `/images/${slug}/`;
  if (typeof img !== 'string' || !img.startsWith(expectedPrefix)) {
    errors.push(`${slug}: frontmatter img must be "${expectedPrefix}<file>" (got ${JSON.stringify(img)})`);
  } else if (!fs.existsSync(path.join(folder, path.basename(img)))) {
    errors.push(`${slug}: thumbnail file "${path.basename(img)}" not found in post folder`);
  }

  // 2. At least one inline body image backed by a local file.
  const refs: string[] = [];
  for (const m of body.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) refs.push(m[1]);
  for (const m of body.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) refs.push(m[1]);
  const localRefs = refs.filter((r) => !r.startsWith('http'));
  const validInline = localRefs.some((r) => {
    const name = r.startsWith(expectedPrefix) ? path.basename(r) : r.replace(/^\.\//, '');
    return fs.existsSync(path.join(folder, name));
  });
  if (!validInline) {
    errors.push(`${slug}: no inline body image with an existing local file`);
  }

  // 3. English body. 4. Music pairing.
  checkLanguage(slug, content);
  checkMusic(slug, content);
}

if (errors.length > 0) {
  console.error(`Post validation failed (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`Post validation passed for ${slugs.length} posts.`);
