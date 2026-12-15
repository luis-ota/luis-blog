# [my personal blog](https://luis-ota.github.io/luis-blog/)

welcome to my personal blog! i will post things that i thing is cool. 


## tech Stack

- **[next.js](https://nextjs.org/)** - a full-stack React framework for fast and dynamic web applications.
- **[bun](https://bun.sh/)** - a lightning-fast JavaScript runtime that boosts performance.
- **[tailwind CSS](https://tailwindcss.com/)** - utility-first CSS framework for beautiful styling with ease.

each blog post is stored in its own folder with the md post inside and assets.

posts must follow the rules in [AGENTS.md](AGENTS.md): thumbnail image for the post list, at least one inline image in the body, english text, and music only if it fits. `bun run prebuild` validates this and fails the build when a post is missing required images.

## build locally
```sh
bun run deploy-local
```

